import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {createRequire} from "node:module";
import {chromium,firefox,webkit,devices,expect} from "@playwright/test";
import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {doc,setDoc,updateDoc,getDocFromServer,Timestamp,FieldPath,increment} from "firebase/firestore";
import {roomDateKey,parseDateKey,dateKey,addUtcDays,currentPeriodMonth,cycleBounds} from "../src/core/billing-cycle-period.js";
import {runCriticalCleaningStress} from "./critical-cleaning-stress.mjs";
import {provisionCurrentAttendancePeriod} from "./current-attendance-period.mjs";

const base="http://127.0.0.1:5178",projectId="demo-p708-production-audit",room="rooms/P708";
assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST,"Run against local Auth and Firestore emulators.");
const env=await initializeTestEnvironment({projectId,firestore:{rules:await fs.readFile("firestore-secure.rules","utf8")}});
const clock=parseDateKey(roomDateKey());
const monday=dateKey(addUtcDays(clock,-((clock.getUTCDay()+6)%7)));
const nextMonday=dateKey(addUtcDays(parseDateKey(monday),7));
const billMonth="2026-08";
const cycleMonth=currentPeriodMonth();
const activeCycle=cycleBounds(cycleMonth);
const password="local-test-password";
const auth=process.env.FIREBASE_AUTH_EMULATOR_HOST;
const testRun=randomUUID();

async function dataFromServer(...path){
  let data;
  await env.withSecurityRulesDisabled(async context=>{
    const snapshot=await getDocFromServer(doc(context.firestore(),room,...path));
    data=snapshot.data();
  });
  return data;
}

const roomPayloadFromServer=async()=>(await dataFromServer()).payload;
const memberDataFromServer=uid=>dataFromServer("memberData",uid);

async function testAccount(kind, browser){
  const email=`${kind}-${browser}-${testRun}@example.test`;
  const response=await fetch(`http://${auth}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-p708-emulator-key`,{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({email,password,returnSecureToken:true})
  });
  const user=await response.json();
  assert.ok(user.localId,JSON.stringify(user.error));
  return {uid:user.localId,email};
}
async function login(page,account,memberCount=2){
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(base);
  await expect(page.locator("#googleLoginButton")).toBeVisible({timeout:15000});
  await page.evaluate(()=>{
    const gate=document.querySelector("#authGateContent");
    window.p708SawUnexpectedAccessRequest=false;
    new MutationObserver(()=>{
      if(gate.querySelector("#requestDisplayName"))window.p708SawUnexpectedAccessRequest=true;
    }).observe(gate,{childList:true,subtree:true});
  });
  await page.evaluate(async ({email,password})=>{
    const {getApp}=await import("https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js");
    const {getAuth,signInWithEmailAndPassword}=await import("https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js");
    await signInWithEmailAndPassword(getAuth(getApp("p708-secure-manager-v5")),email,password);
  },{email:account.email,password});
  await expect(page.locator("#authGate")).toBeHidden({timeout:15000});
  await expect(page.locator("#kpiMembers")).toHaveText(String(memberCount));
  assert.equal(await page.evaluate(()=>window.p708SawUnexpectedAccessRequest),false,"a pending permission lookup must not show the access-request form");
  return errors;
}
function assertBrowserErrors(name,errors){
  const emulatorWarnings=errors.filter(message=>name==="webkit"&&
    /127\.0\.0\.1:8080\/google\.firestore\.v1\.Firestore\/(Listen|Write)\/channel\?.*due to access control checks\./.test(message));
  if(emulatorWarnings.length)console.log(`WebKit reported ${emulatorWarnings.length} local emulator transport warnings.`);
  assert.deepEqual(errors.filter(message=>!emulatorWarnings.includes(message)),[]);
}

async function clickDuringSync(button,useTouch,changeOtherTask=true){
  await button.evaluate((element,changeTask)=>element.addEventListener("pointerdown",()=>{
    if(!changeTask){renderAll();return;}
    const [taskId]=element.closest("tr").dataset.taskKey.split(":");
    const otherTask=currentSchedule().assignments.find(assignment=>assignment.taskId!==taskId);
    const reassigned=otherTask.reassigned;
    otherTask.reassigned=!reassigned;
    renderAll();
    otherTask.reassigned=reassigned;
  },{once:true}),changeOtherTask);
  if(useTouch)await button.tap();
  else await button.click();
}

async function holdAttendanceWrite(page){
  await page.evaluate(()=>{
    const original=realtimeEngine.saveBillingDays;
    realtimeEngine.saveBillingDays=async args=>{
      await new Promise(resolve=>{window.releaseAttendanceWrite=resolve;});
      realtimeEngine.saveBillingDays=original;
      return original(args);
    };
  });
}

async function exerciseBillingClose(manager,activate,admin,member){
  const sharedDays={[activeCycle.start]:true};
  await env.withSecurityRulesDisabled(async context=>{
    const db=context.firestore();
    await setDoc(doc(db,room,"memberData",admin.uid),{memberId:"a",presence:true,
      billingMonths:{[cycleMonth]:{days:{"1":true}}}});
    await setDoc(doc(db,room,"memberData",member.uid),{memberId:"b",presence:true,
      billingMonths:{[cycleMonth]:{days:{[activeCycle.start]:false}}}});
    await updateDoc(doc(db,room),new FieldPath("payload","billingMonths",cycleMonth),{
      id:"bill-cycle",month:cycleMonth,cycleMode:"28-27",cycleRule:"29-28",
      cycleStart:activeCycle.start,cycleEnd:activeCycle.end,electricity:5000,water:1000,closed:false,
      people:{
        "person:a":{id:"a",memberId:"a",name:"An",days:{}},
        "person:b":{id:"b",memberId:"b",name:"Bình",days:sharedDays,daysShared:true}
      }
    },"revision",increment(1));
  });
  await manager.goto(base+"/#billing");
  await manager.locator("#billMonth").fill(cycleMonth);
  await manager.locator("#billMonth").dispatchEvent("change");
  await expect(manager.locator("#billingTable")).toContainText("3.000");
  const openConfirmation=async()=>{
    await manager.locator("#billCloseButton").press("Enter");
    await expect(manager.locator("#billingDecisionModal")).toBeVisible();
  };
  await openConfirmation();
  await env.withSecurityRulesDisabled(async context=>{
    await updateDoc(doc(context.firestore(),room),new FieldPath("payload","billingMonths",cycleMonth,"electricity"),7000,
      "revision",increment(1));
  });
  await expect(manager.locator("#billingTable")).toContainText("4.000");
  await activate(manager.locator("#billingDecisionSave"));
  await expect(manager.locator("#toast")).toContainText("Ngày ở hoặc hóa đơn vừa thay đổi");
  await expect(manager.locator("#billingDecisionModal")).toBeHidden();
  assert.equal((await roomPayloadFromServer()).billingMonths[cycleMonth].closed,false);
  const before=await roomPayloadFromServer();
  const memberDocs=()=>Promise.all([memberDataFromServer(admin.uid),memberDataFromServer(member.uid)]);
  const membersBefore=await memberDocs();
  await manager.evaluate(()=>{window.p708ReorderBillRead=true;});
  await openConfirmation();
  await activate(manager.locator("#billingDecisionSave"));
  await expect(manager.locator("#billingDecisionModal")).toBeHidden();
  await manager.evaluate(()=>{window.p708ReorderBillRead=false;});
  const {billingMonths,...unrelated}=await roomPayloadFromServer();
  const {[cycleMonth]:closed,...otherMonths}=billingMonths;
  assert.equal(closed.closed,true);
  assert.equal(closed.closedDaysVersion,1);
  assert.equal(closed.people["person:a"].days[`${cycleMonth}-01`],true);
  assert.deepEqual(closed.people["person:b"].days,sharedDays);
  const {billingMonths:{[cycleMonth]:priorBill,...priorMonths},...priorUnrelated}=before;
  assert.equal(closed.electricity,priorBill.electricity);
  assert.deepEqual(otherMonths,priorMonths,"closing a period must leave other bills intact");
  assert.deepEqual(unrelated,priorUnrelated,"closing a period must leave room data intact");
  assert.deepEqual(await memberDocs(),membersBefore,"closing a period must leave private member data intact");
}

async function exerciseCleaningRecreation(manager,resident,activate,member,week=monday){
  const route=`${base}/#cleaning?week=${week}`;
  const current=async()=>(await roomPayloadFromServer()).schedules[week];
  await manager.goto(route);
  await activate(manager.locator("#allPresentButton"));
  await expect(manager.locator("#toast")).toContainText("Đã đánh dấu tất cả có mặt");
  const create=async()=>{
    await activate(manager.locator("#createScheduleButton"));
    await expect(manager.locator("#schedulePreviewModal")).toBeVisible();
    for(const task of ["lavabo","lau","san"]){
      await manager.locator(`[data-preview-task="${task}"]`).selectOption("b");
    }
    await manager.locator('[data-preview-task="rac"]').selectOption("");
    await activate(manager.locator("#confirmScheduleButton"));
  };
  await create();
  await expect(manager.locator("#cleanScheduleBox")).toHaveAttribute("data-schedule-id",/.+/);
  const originalId=await manager.locator("#cleanScheduleBox").getAttribute("data-schedule-id");
  await expect.poll(async()=>(await current())?.id).toBe(originalId);
  manager.once("dialog",dialog=>dialog.accept());
  await activate(manager.locator("#deleteScheduleButton"));
  await expect(manager.locator("#toast")).toContainText("Đã xóa tuần khỏi máy chủ");
  const deleted=await dataFromServer();
  assert.equal(deleted.payload.schedules[week],undefined);
  assert.equal(deleted.payload._sync.deletedSchedules[week].scheduleId,originalId);
  await expect(manager.locator("#cleanWeek")).toHaveValue(week);
  await manager.evaluate(()=>{window.p708ReorderScheduleRead=true;});
  await create();
  await expect(manager.locator("#cleanScheduleBox")).toHaveAttribute("data-schedule-id",/.+/);
  await expect.poll(async()=>(await current())?.id).toBeTruthy();
  await manager.evaluate(()=>{window.p708ReorderScheduleRead=false;});
  const recreated=await dataFromServer();
  const scheduleId=recreated.payload.schedules[week].id;
  assert.notEqual(scheduleId,originalId);
  assert.equal(recreated.payload._sync.deletedSchedules[week],undefined);
  assert.equal(recreated.deletedSchedules[week],undefined);
  await resident.goto(route);
  await expect(resident.locator("#cleanScheduleBox")).toHaveAttribute("data-schedule-id",scheduleId);
  await resident.evaluate(({week,scheduleId})=>realtimeEngine.submitTask({
    weekStart:week,scheduleId,taskId:"lavabo",taskName:"Lavabo",memberId:"b",checks:["task","finish"]
  }),{week,scheduleId});
  await manager.evaluate(({week,scheduleId})=>realtimeEngine.completeTask({
    weekStart:week,scheduleId,taskId:"lau",memberId:"b"
  }),{week,scheduleId});
  const memberBefore=await memberDataFromServer(member.uid);
  manager.once("dialog",dialog=>dialog.accept());
  await activate(manager.locator('[data-presence="b"]'));
  await expect(manager.locator("#toast")).toContainText("Đã tự điều chỉnh");
  const updated=await current();
  assert.equal(updated.id,scheduleId);
  assert.deepEqual(updated.absentMemberIds,["b"]);
  const tasks=Object.fromEntries(updated.assignments.map(task=>[task.taskId,task]));
  assert.ok(tasks.san.personId&&tasks.san.personId!=="b"&&!tasks.san.cut);
  assert.equal(tasks.lau.personId,"b");
  assert.equal(tasks.lau.completed,true);
  assert.equal(tasks.lavabo.personId,"b");
  assert.equal((await dataFromServer("taskSubmissions",`${week}__lavabo__b`)).status,"submitted");
  assert.equal(tasks.rac.cut,true);
  await expect(resident.locator('[data-presence="b"]')).toHaveClass(/off/);
  if(memberBefore){
    const after=await memberDataFromServer(member.uid);
    assert.equal(after.presence,false);
    assert.deepEqual(after.billingMonths,memberBefore.billingMonths);
  }
  await activate(manager.locator("#manualScheduleButton"));
  await manager.locator('[data-manual-task="san"]').selectOption("");
  await activate(manager.locator("#saveManualScheduleButton"));
  await expect.poll(async()=>(await current()).assignments.find(task=>task.taskId==="san").cut).toBe(true);
  await activate(manager.locator("#allPresentButton"));
  await expect(manager.locator("#toast")).toContainText("Đã đánh dấu tất cả có mặt");
  assert.equal((await current()).assignments.find(task=>task.taskId==="san").cut,true);
}

async function exercise(engine,name,width){
  await env.clearFirestore();
  const admin=await testAccount("admin",name),member=await testAccount("member",name);
  await env.withSecurityRulesDisabled(async context=>{
    const db=context.firestore(),stamp=Timestamp.now();
    await setDoc(doc(db,room,"security","config"),{roomCode:"P708",adminUid:admin.uid,createdAt:stamp});
    await setDoc(doc(db,room,"access",admin.uid),{active:true,role:"admin",memberId:"a",displayName:"An",email:admin.email});
    await setDoc(doc(db,room,"access",member.uid),{active:true,role:"member",memberId:"b",displayName:"Bình",email:member.email});
    await setDoc(doc(db,room),{schemaVersion:5,roomCode:"P708",revision:1,lastAdminUid:admin.uid,lastDeviceId:"fixture",updatedAt:stamp,payload:{
      members:{a:{id:"a",name:"An"},b:{id:"b",name:"Bình"}},presence:{a:true,b:true},schedules:{},settings:{},
      billingMonths:{"2024-09":{id:"old-closed-bill",month:"2024-09",electricity:0,water:0,closed:true,people:{
        "person:b":{id:"b",memberId:"b",name:"Bình",days:{"1":true},paid:true,paidAmount:0}
      }},[billMonth]:{id:"bill-1",month:billMonth,electricity:10000,water:2000,closed:false,people:{
        "person:a":{id:"a",memberId:"a",name:"An",days:{"1":true},paid:false,paidAmount:0},
        "person:b":{id:"b",memberId:"b",name:"Bình",days:{"1":true},paid:false,paidAmount:0}
      }},[cycleMonth]:{id:"bill-cycle",month:cycleMonth,cycleMode:"29-28",cycleStart:activeCycle.start,cycleEnd:activeCycle.end,
        electricity:5000,water:1000,closed:false,people:{"person:b":{id:"b",memberId:"b",name:"Bình",days:{"1":true}}}}
      }
    }});
  });
  const channel=name==="chromium"?process.env.P708_QA_CHROMIUM_CHANNEL:undefined;
  const browser=await engine.launch({channel});
  const activate=target=>name==="webkit"?target.press("Enter"):target.click();
  try{
    const viewport={width,height:820},mobileOptions=name==="webkit"?devices["iPhone 13"]:{};
    const hasTouch=name==="webkit";
    const managerContext=await browser.newContext({...mobileOptions,viewport,hasTouch,timezoneId:"America/Los_Angeles"});
    const manager=await managerContext.newPage();
    const resident=await browser.newPage({...mobileOptions,viewport,hasTouch,timezoneId:"Asia/Ho_Chi_Minh"});
    const firestore="https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
    if(name==="chromium"){
      await manager.route(firestore,route=>route.fulfill({
        contentType:"text/javascript",
        body:`export * from "${firestore}?p708-original";
          import {runTransaction as transact} from "${firestore}?p708-original";
          export async function runTransaction(...args){
            if(window.p708HoldTransaction)await new Promise(resolve=>{window.p708ReleaseTransaction=resolve;});
            if(!window.p708ReorderBillRead&&!window.p708ReorderScheduleRead)return transact(...args);
            const [db,update,options]=args;
            return transact(db,tx=>{
              const get=tx.get.bind(tx);
              tx.get=async ref=>{
                const snapshot=await get(ref);
                if(ref.path!=="rooms/P708")return snapshot;
                const data=snapshot.data.bind(snapshot);
                snapshot.data=()=>{
                  const value=data();
                  const map=window.p708ReorderBillRead?value.payload.billingMonths:value.payload._sync?.deletedSchedules;
                  for(const key of Object.keys(map||{})){
                    map[key]=Object.fromEntries(Object.entries(map[key]).reverse());
                  }
                  return value;
                };
                return snapshot;
              };
              return update(tx);
            },options);
          }`
      }));
    }
    if(hasTouch){
      if(!process.argv.includes("--safari")){
        for(const page of [manager,resident])await page.addInitScript(()=>Object.defineProperty(navigator,"standalone",{value:true}));
      }
      await resident.route(firestore,route=>route.fulfill({
        contentType:"text/javascript",
        body:`export * from "${firestore}?p708-original";
          import {onSnapshot as subscribe} from "${firestore}?p708-original";
          export function onSnapshot(ref,...args){
            if(ref.path?.includes("/access/")){
              const index=typeof args[0]==="function"?0:1,receive=args[index];
              args[index]=snapshot=>setTimeout(()=>receive(snapshot),1000);
            }
            return subscribe(ref,...args);
          }`
      }));
    }
    const managerErrors=await login(manager,admin), residentErrors=await login(resident,member);
    if(process.argv.includes("--schedule-only")){
      await exerciseCleaningRecreation(manager,resident,activate,member);
      assertBrowserErrors(name,managerErrors);
      assertBrowserErrors(name,residentErrors);
      console.log(`Cleaning scheduling QA passed: ${name}`);
      return member;
    }
    if(process.argv.includes("--billing-only")){
      await exerciseBillingClose(manager,activate,admin,member);
      assertBrowserErrors(name,managerErrors);
      assertBrowserErrors(name,residentErrors);
      console.log(`Billing closing QA passed: ${name}`);
      return member;
    }
    await expect(resident.locator("#homeGreeting")).toHaveText("P708 · Bình");
    if(hasTouch&&process.argv.includes("--safari")){
      const help=resident.locator("#mobileInstallHelp"),guide=resident.locator("#installGuideModal");
      await expect(help).toBeVisible();
      await expect(guide).toBeHidden();
      await help.tap();
      await expect(guide).toBeVisible();
      await resident.locator("#installGuideClose").tap();
      await expect(guide).toBeHidden();
    }
    assert.ok(await manager.evaluate(async()=>{
      const first=realtimeEngine.forceSync(),second=realtimeEngine.forceSync();
      return first===second&&await first;
    }),"simultaneous sync calls should use the same server read");
    await expect(manager.locator("#homeDate")).toHaveText(await resident.locator("#homeDate").innerText());
    const overflow=await resident.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
    assert.equal(overflow,false,"dashboard fits the viewport");
    await resident.emulateMedia({colorScheme:"dark"});
    await expect(resident.locator("html")).toHaveAttribute("data-theme","dark");
    await resident.emulateMedia({colorScheme:"light"});
    await expect(resident.locator("html")).toHaveAttribute("data-theme","light");
    await resident.locator("#themeButton").click();
    await expect(resident.locator("html")).toHaveAttribute("data-theme","dark");
    await expect(resident.locator("#appThemeColor")).toHaveAttribute("content","#141826");
    await resident.locator("#notificationButton").click();
    await expect(resident.locator("#noticeModal")).toBeVisible();
    await expect(resident.locator("#noticeList")).toContainText("Không có thông báo mới");
    await resident.locator('[data-close=noticeModal]').click();
    await resident.screenshot({path:`test-results/p708-${name}-dashboard.png`});

    await manager.locator(".room-shortcuts [data-go=cleaning]").click();
    await manager.locator("#cleanWeek").fill(monday);
    await manager.locator("#createScheduleButton").click();
    await expect(manager.locator("#schedulePreviewModal")).toBeVisible();
    await manager.locator('[data-preview-task=lavabo]').selectOption("b");
    await manager.locator("#confirmScheduleButton").click();
    await expect(manager.locator("#manualScheduleButton")).toBeEnabled();
    await expect(resident.locator("#kpiTasks")).toHaveText("0/6");
    await expect(resident.locator("#page-home #homePetDetails")).toHaveCount(0);
    const manualTask=manager.locator('[data-manual-task="rac"]');
    await manager.locator("#manualScheduleButton").click();
    const originalPerson=await manualTask.inputValue();
    await manualTask.selectOption("");
    await activate(manager.locator("#saveManualScheduleButton"));
    await expect(manager.locator("#manualModal")).toBeHidden();
    await expect.poll(async()=>(await roomPayloadFromServer()).schedules[monday].assignments.find(task=>task.taskId==="rac").cut).toBe(true);
    if(name==="chromium"){
      const scheduleId=(await roomPayloadFromServer()).schedules[monday].id;
      const change={weekStart:monday,scheduleId,changes:[{taskId:"rac",previousPersonId:originalPerson,memberId:null}]};
      await assert.rejects(manager.evaluate(args=>realtimeEngine.editScheduleAssignments(args),change),/vừa thay đổi/i);
      await assert.rejects(resident.evaluate(args=>realtimeEngine.editScheduleAssignments(args),change),/trưởng phòng/i);
    }
    await manager.locator("#manualScheduleButton").click();
    await manualTask.selectOption(originalPerson);
    await activate(manager.locator("#saveManualScheduleButton"));
    await expect(manager.locator("#manualModal")).toBeHidden();
    await expect(resident.locator("#kpiTasks")).toHaveText("0/6");
    await env.withSecurityRulesDisabled(async context=>{
      // Cover older schedules with missing UI defaults while a member changes presence.
      await updateDoc(doc(context.firestore(),room),new FieldPath("payload","schedules",nextMonday),{
        id:"qa-upcoming",weekStart:nextMonday,locked:true,
        assignments:[{taskId:"rac",task:"Chà tường",personId:"b",personName:"Bình",completed:false}]
      },"revision",increment(1));
    });
    const openDuty=link=>hasTouch?link.tap():link.click();
    await manager.goto(`${base}/#cleaning?week=${nextMonday}`);
    await expect(manager.locator("#manualScheduleButton")).toBeEnabled();
    await manager.goto(`${base}/#cleaning?week=${monday}`);
    const nextDuty=resident.locator("#myDutyNext");
    await expect(nextDuty).toHaveAttribute("href",`#my-cleaning?week=${nextMonday}`);
    await resident.locator("#notificationButton").click();
    const notices=resident.locator("#noticeList");
    await expect(notices.locator("[data-open-notice]")).toHaveCount(1);
    await expect(notices).toContainText("Lịch trực tuần mới");
    await activate(notices.getByRole("button",{name:/Lịch trực tuần mới/}));
    await expect(resident).toHaveURL(new RegExp(`#my-cleaning\\?week=${nextMonday}$`));
    await resident.locator("#notificationButton").click();
    await expect(notices).toContainText("Không có thông báo mới");
    await resident.locator('[data-close=noticeModal]').click();
    await resident.goto(base+"/#home");
    if(name==="chromium"){
      const android=await browser.newPage(devices["Pixel 7"]);
      try{
        const androidErrors=await login(android,member);
        await android.locator("#openMyCleaning").tap();
        await expect(android.locator("#cleanScheduleBox")).toContainText("Lavabo");
        await android.waitForFunction(()=>!!navigator.serviceWorker.controller);
        await android.addInitScript(()=>{
          const match=window.matchMedia.bind(window);
          window.matchMedia=media=>{
            const query=match(media);
            if(media==="(display-mode: standalone)")Object.defineProperty(query,"matches",{value:true});
            return query;
          };
        });
        await android.reload();
        assert.equal(await android.evaluate(()=>matchMedia("(display-mode: standalone)").matches),true);
        await expect(android.locator("#cleanFilter")).toHaveValue("mine");
        await expect(android.locator("#cleanScheduleBox")).toContainText("Lavabo");
        assertBrowserErrors(name,androidErrors);
        console.log("Android Chrome and standalone PWA emulation preserved personal duty across reload.");
      }finally{await android.close();}
    }
    await openDuty(nextDuty);
    await expect(resident.locator("#cleanScheduleBox")).toHaveAttribute("data-schedule-id","qa-upcoming");
    await resident.reload();
    await expect(resident.locator("#themeButton")).toHaveAttribute("aria-pressed","true");
    await expect(resident.locator("#cleanFilter")).toHaveValue("mine");
    await expect(resident.locator("#cleanScheduleBox")).toHaveAttribute("data-schedule-id","qa-upcoming");
    await resident.goto(base+"/#home");
    await openDuty(resident.locator("#openMyCleaning"));
    await expect(resident).toHaveURL(/#my-cleaning$/);
    await expect(resident.locator("#cleanFilter")).toHaveValue("mine");
    await expect(resident.locator("#cleanScheduleBox")).not.toHaveAttribute("data-schedule-id","qa-upcoming");
    await expect(resident.locator("#createScheduleButton")).toBeHidden();
    const taskRow=resident.locator("#cleanScheduleBox tr").filter({hasText:"Lavabo"});
    await activate(taskRow.getByRole("button",{name:"Bắt đầu"}));
    await expect(taskRow).toContainText("Đang thực hiện");
    await clickDuringSync(taskRow.getByRole("button",{name:"Tôi đã làm"}),hasTouch);
    await expect(resident.locator("#taskChecklistModal")).toBeVisible();
    await resident.locator('#taskChecklistForm [value="task"]').check();
    await resident.locator('#taskChecklistForm [value="finish"]').check();
    await activate(resident.getByRole("button",{name:"Gửi xác nhận"}));
    await expect(taskRow).toContainText("Chờ xác nhận");
    if(name==="chromium"){
      const scheduleId=(await roomPayloadFromServer()).schedules[monday].id;
      await assert.rejects(manager.evaluate(args=>realtimeEngine.editScheduleAssignments(args),{
        weekStart:monday,scheduleId,changes:[{taskId:"lavabo",previousPersonId:"b",memberId:"a"}]
      }),/đã có báo cáo/i);
    }
    const managerTask=manager.locator("#cleanScheduleBox tr").filter({hasText:"Lavabo"});
    if(name==="chromium"){
      await expect(managerTask.getByRole("button",{name:"Xác nhận",exact:true})).toBeVisible();
      const report=await dataFromServer("taskSubmissions",`${monday}__lavabo__b`);
      assert.equal(report.status,"submitted");
      const staleCleanup=await manager.evaluate(weekStart=>realtimeEngine.reconcileTaskSubmissions({weekStart,assignments:[]}),monday);
      assert.equal(staleCleanup,0,"a stale repair roster must not delete a valid report");
      assert.equal((await dataFromServer("taskSubmissions",`${monday}__lavabo__b`)).status,"submitted");
      console.log("CRIT-stale-cleanup: server report remains submitted; cleanup deleted 0 documents.");
      await clickDuringSync(managerTask.getByRole("button",{name:"Làm lại"}),false);
      await expect(taskRow).toContainText("Cần làm lại");
      await expect(resident.locator('#homePetGarden [data-garden-member="b"]')).toContainText("0 EXP");
      await clickDuringSync(taskRow.getByRole("button",{name:"Tôi đã làm"}),false);
      await resident.locator('#taskChecklistForm [value="task"]').check();
      await resident.locator('#taskChecklistForm [value="finish"]').check();
      await activate(resident.getByRole("button",{name:"Gửi xác nhận"}));
      await expect(taskRow).toContainText("Chờ xác nhận");
      const staleReview=manager.evaluate(({submissionId,submittedAt})=>realtimeEngine.reviewTask({submissionId,status:"approved",expectedSubmittedAt:submittedAt}),{
        submissionId:`${monday}__lavabo__b`,submittedAt:{seconds:report.submittedAt.seconds,nanoseconds:report.submittedAt.nanoseconds}
      });
      await assert.rejects(staleReview,/báo cáo mới/i);
      assert.equal((await dataFromServer("taskSubmissions",`${monday}__lavabo__b`)).status,"submitted");
      console.log("CRIT-stale-review: the older timestamp was rejected; replacement report remains submitted.");
    }
    const approval=managerTask.getByRole("button",{name:"Xác nhận",exact:true});
    await expect(approval).toBeEnabled();
    await clickDuringSync(approval,hasTouch);
    await expect(taskRow).toContainText("Đã xong");
    if(name==="chromium"){
      const submissionId=`${monday}__lavabo__b`,{submittedAt}=await dataFromServer("taskSubmissions",submissionId);
      await manager.evaluate(async args=>{
        await Promise.all([realtimeEngine.reviewTask(args),realtimeEngine.reviewTask(args)]);
      },{submissionId,status:"approved",expectedSubmittedAt:{seconds:submittedAt.seconds,nanoseconds:submittedAt.nanoseconds}});
    }
    await resident.reload();
    await expect(resident.locator("#authGate")).toBeHidden();
    await expect(resident.locator("#cleanFilter")).toHaveValue("mine");
    await expect(resident.locator("#cleanScheduleBox tr").filter({hasText:"Lavabo"})).toContainText("Đã xong");
    const approved=await dataFromServer("taskSubmissions",`${monday}__lavabo__b`);
    await expect(taskRow.locator("time")).toHaveAttribute("datetime",roomDateKey(approved.reviewedAt.toMillis()));
    await manager.locator("#manualScheduleButton").click();
    await expect(manager.locator('[data-manual-task="lavabo"]')).toBeDisabled();
    await manager.locator('#manualModal .modal-actions [data-close="manualModal"]').click();
    await expect(resident.locator('#homePetGarden [data-garden-member="b"]')).toContainText("10 EXP");
    await expect(taskRow.getByRole("button",{name:"Yêu cầu làm lại"})).toHaveCount(0);
    manager.once("dialog",dialog=>dialog.accept());
    await clickDuringSync(managerTask.getByRole("button",{name:"Yêu cầu làm lại"}),hasTouch);
    await expect(taskRow).toContainText("Cần làm lại");
    await expect(resident.locator('#homePetGarden [data-garden-member="b"]')).toContainText("0 EXP");
    assert.equal((await dataFromServer("taskSubmissions",`${monday}__lavabo__b`)).status,"rejected");
    assert.equal((await roomPayloadFromServer()).schedules[monday].assignments.find(task=>task.taskId==="lavabo").completed,false);
    await clickDuringSync(taskRow.getByRole("button",{name:"Tôi đã làm"}),hasTouch);
    await resident.locator('#taskChecklistForm [value="task"]').check();
    await resident.locator('#taskChecklistForm [value="finish"]').check();
    await activate(resident.getByRole("button",{name:"Gửi xác nhận"}));
    await expect(taskRow).toContainText("Chờ xác nhận");
    await clickDuringSync(approval,hasTouch);
    await expect(taskRow).toContainText("Đã xong");
    await expect(resident.locator('#homePetGarden [data-garden-member="b"]')).toContainText("10 EXP");
    await activate(resident.locator("[data-swap-task]").first());
    await expect(resident.locator("#swapTaskModal")).toBeVisible();
    await activate(resident.locator("#sendSwapButton"));
    await expect(resident.locator("#swapTaskModal")).toBeHidden();
    await activate(manager.locator("#taskSwapList").locator("..").locator("summary"));
    await activate(manager.locator("#taskSwapList").getByRole("button",{name:"Duyệt đổi"}));
    await expect(manager.locator("#taskSwapList")).toContainText("Đã đổi");
    await expect(resident.locator("#cleanScheduleBox")).toContainText("Đã đổi");
    const manualRow=manager.locator('#cleanScheduleBox tr[data-task-key^="san:"]');
    await clickDuringSync(manualRow.getByRole("button",{name:"Đánh dấu xong"}),hasTouch);
    await expect(manualRow).toContainText("Đã xong");
    const manualCompletion=(await roomPayloadFromServer()).schedules[monday].assignments.find(task=>task.taskId==="san").completedAt;
    assert.ok(manualCompletion,"direct completion persists a date");
    await expect(manualRow.locator("time")).toHaveAttribute("datetime",roomDateKey(Date.parse(manualCompletion)));
    manager.once("dialog",dialog=>dialog.accept());
    await clickDuringSync(manualRow.getByRole("button",{name:"Yêu cầu làm lại"}),hasTouch);
    await expect(manualRow).toContainText("Cần làm lại");
    await clickDuringSync(manualRow.getByRole("button",{name:"Đánh dấu xong"}),hasTouch);
    await expect(manualRow).toContainText("Đã xong");

    if(name==="chromium"){
      const applicant=await testAccount("pending-removal",name);
      await env.withSecurityRulesDisabled(async context=>{
        await setDoc(doc(context.firestore(),room,"accessRequests",applicant.uid),{
          ...applicant,displayName:"Ứng viên QA",status:"pending",requestedAt:Timestamp.now(),updatedAt:Timestamp.now()
        });
      });
      await manager.locator("#cleanMemberName").fill("Thành viên QA");
      await manager.locator("#addMemberButton").click();
      await expect(manager.locator("#kpiMembers")).toHaveText("3");
      await manager.locator("#accountButton").click();
      const requestRow=manager.locator(".access-row").filter({hasText:"Ứng viên QA"});
      await expect(requestRow).toBeVisible();
      manager.once("dialog",dialog=>dialog.accept());
      await requestRow.getByRole("button",{name:"Xóa yêu cầu"}).click();
      await expect(requestRow).toHaveCount(0);
      assert.equal(await dataFromServer("accessRequests",applicant.uid),undefined);
      await assert.rejects(manager.evaluate(uid=>realtimeEngine.approveRequest({uid,memberId:"b"}),applicant.uid),/không còn tồn tại/i);
      assert.equal(await dataFromServer("access",applicant.uid),undefined);
      manager.once("dialog",dialog=>dialog.accept());
      await manager.locator("#accessModalBody .room-presence").filter({hasText:"Thành viên QA"}).getByRole("button",{name:"Xóa thành viên"}).click();
      await expect(manager.locator("#kpiMembers")).toHaveText("2");
      await expect(manager.getByRole("heading",{name:"Danh sách thành viên (2)"})).toBeVisible();
      await manager.locator('#accessModal .modal-actions [data-close="accessModal"]').click();
      console.log("Manager undo, resubmission, pending request dismissal and roster removal passed.");
    }

    await resident.goto(base+"/#billing");
    await resident.locator("#billMonth").fill(billMonth);
    await resident.locator("#billMonth").dispatchEvent("change");
    const otherPerson=resident.locator('#billPeopleList [data-person="a"]');
    if(hasTouch)await otherPerson.tap();else await otherPerson.click();
    await expect(resident.locator("#calendarPersonTitle")).toHaveText("Lịch ở của An");
    await expect(resident.locator(`[data-billing-date="${billMonth}-02"]`)).toBeDisabled();
    await activate(resident.locator('#billPeopleList [data-person="b"]'));
    await expect(resident.locator("#calendarPersonTitle")).toHaveText("Lịch ở của Bình");
    if(name==="firefox")await resident.goto(base+`/#cleaning?week=${monday}`);

    {
      // Cover presence-first and billing-first independently on fresh member documents.
      assert.equal(await memberDataFromServer(member.uid),undefined);
      const presenceFirst=name==="firefox";
      if(presenceFirst){
        const presence=resident.locator('[data-presence="b"]');
        await expect(resident.locator('[data-presence="a"]')).toBeDisabled();
        await assert.rejects(resident.evaluate(()=>realtimeEngine.saveOwnPresence({memberId:"a",present:false})),/chính mình/i);
        resident.once("dialog",dialog=>dialog.accept());
        await clickDuringSync(presence,false,false);
        await expect.poll(async()=>(await memberDataFromServer(member.uid))?.presence).toBe(false);
        assert.deepEqual((await memberDataFromServer(member.uid)).billingMonths,{});
        await expect(manager.locator('[data-presence="b"]')).toHaveClass(/off/);
        await expect(resident.locator("#toast")).toHaveText("Đã đánh dấu vắng");
        assert.equal((await roomPayloadFromServer()).schedules[nextMonday].id,"qa-upcoming");
      }

      await resident.goto(base+"/#billing");
      await resident.locator("#billMonth").fill(billMonth);
      await resident.locator("#billMonth").dispatchEvent("change");
      const memberSecondDay=resident.locator(`[data-billing-date="${billMonth}-02"]`);
      await expect(memberSecondDay).toBeEnabled();
      if(name==="chromium"){
        await assert.rejects(resident.evaluate(month=>realtimeEngine.saveBillingDays({
          month,billId:"bill-1",personId:"a",memberId:"a",changes:{"2":true}
        }),billMonth),/ngày ở của mình/i);
      }
      const initial=(await dataFromServer()).revision;
      const previousDay=(await roomPayloadFromServer()).billingMonths[billMonth].people["person:b"].days["2"];
      await holdAttendanceWrite(resident);
      await clickDuringSync(memberSecondDay,hasTouch,false);
      await expect(memberSecondDay).toHaveAttribute("aria-pressed","true");
      await expect(memberSecondDay).toHaveAttribute("aria-busy","true");
      assert.equal((await roomPayloadFromServer()).billingMonths[billMonth].people["person:b"].days["2"],previousDay);
      await clickDuringSync(memberSecondDay,hasTouch,false);
      await expect(memberSecondDay).toHaveAttribute("aria-pressed","true");
      await resident.evaluate(()=>window.releaseAttendanceWrite());
      await expect.poll(async()=>(await memberDataFromServer(member.uid))?.billingMonths[billMonth]?.days["2"]).toBe(true);
      const personalData=await memberDataFromServer(member.uid);
      assert.equal(personalData.presence,!presenceFirst);
      assert.equal(personalData.billingMonths[billMonth].days["1"],true,"the pre-existing room day is preserved");
      await expect.poll(async()=>(await roomPayloadFromServer()).billingMonths[billMonth].people["person:b"].days["2"]).toBe(true);
      assert.equal((await dataFromServer()).revision,initial+1,"rapid taps issue one attendance write");
      await expect(resident.locator("#toast")).toHaveText("ngày 2: Có ở");
      await expect(resident.locator("#billingRosterPeople")).toHaveText("Bình");
      await resident.reload();
      await expect(resident.locator("#authGate")).toBeHidden();
      await expect(resident.locator("#billMonth")).toHaveValue(billMonth);
      await expect(memberSecondDay).toHaveAttribute("aria-pressed","true");
      await clickDuringSync(memberSecondDay,hasTouch,false);
      await expect.poll(async()=>(await memberDataFromServer(member.uid))?.billingMonths[billMonth]?.days["2"]).toBe(false);
      if(name==="chromium"){
        await resident.context().setOffline(true);
        try{
          await clickDuringSync(memberSecondDay,false,false);
          await expect(resident.locator("#toast")).toContainText("ngoại tuyến");
          await expect(memberSecondDay).toHaveAttribute("aria-pressed","false");
          assert.equal((await roomPayloadFromServer()).billingMonths[billMonth].people["person:b"].days["2"],false);
        }finally{await resident.context().setOffline(false);}
        await holdAttendanceWrite(resident);
        await clickDuringSync(memberSecondDay,false,false);
        await expect(memberSecondDay).toHaveAttribute("aria-pressed","true");
        const changePeriodLock=closed=>env.withSecurityRulesDisabled(async context=>{
          await updateDoc(doc(context.firestore(),room),new FieldPath("payload","billingMonths",billMonth,"closed"),closed,"revision",increment(1));
        });
        await changePeriodLock(true);
        try{
          await resident.evaluate(()=>window.releaseAttendanceWrite());
          await expect(resident.locator("#toast")).toContainText("Kỳ điện nước đã chốt");
          await expect(memberSecondDay).toHaveAttribute("aria-pressed","false");
        }finally{await changePeriodLock(false);}
        const secondDevice=await browser.newPage({viewport,timezoneId:"America/Los_Angeles"});
        try{
          await login(secondDevice,member);
          const save=(device,changes)=>device.evaluate(async({month,changes})=>{
            return realtimeEngine.saveBillingDays({month,billId:"bill-1",personId:"b",memberId:"b",changes,
              audit:{action:"UPDATE_BILL_DAY",targetMemberId:"b",summary:"Concurrent day test"}});
          },{month:billMonth,changes});
          await Promise.all([save(resident,{"10":true}),save(secondDevice,{"11":true})]);
          const days=()=>roomPayloadFromServer().then(payload=>payload.billingMonths[billMonth].people["person:b"].days);
          const mergedDays=await days();
          assert.equal(mergedDays["10"],true);
          assert.equal(mergedDays["11"],true);
          await secondDevice.goto(base+"/#billing");
          await secondDevice.locator("#billMonth").fill(billMonth);
          await secondDevice.locator("#billMonth").dispatchEvent("change");
          await expect(secondDevice.locator(`[data-billing-date="${billMonth}-10"]`)).toHaveAttribute("aria-pressed","true");
          await Promise.all([save(resident,{"10":false}),save(secondDevice,{"10":false})]);
          assert.equal((await days())["10"],false);
          assert.equal((await days())["11"],true);
          await secondDevice.context().setOffline(true);
          await assert.rejects(save(secondDevice,{"12":true}),/ngoại tuyến/i);
          await secondDevice.context().setOffline(false);
          await secondDevice.evaluate(()=>realtimeEngine.forceSync());
          await save(secondDevice,{"11":false});
          assert.equal((await days())["11"],false);
          assert.equal((await days())["12"]===true,false);
          assert.equal((await days())["1"],true);
        }finally{await secondDevice.close();}
        await env.withSecurityRulesDisabled(async context=>{
          // Reproduce a date-mode bill saved by an older app with numeric day keys.
          await updateDoc(doc(context.firestore(),room),
            new FieldPath("payload","billingMonths",cycleMonth,"people","person:b","days"),{"1":true},
            "revision",increment(1));
        });
        await resident.locator("#billMonth").fill(cycleMonth);
        await resident.locator("#billMonth").dispatchEvent("change");
        const cycleDay=resident.locator(`[data-billing-date="${cycleMonth}-01"]`);
        await expect(cycleDay).toHaveAttribute("aria-pressed","true");
        await clickDuringSync(cycleDay,false,false);
        await expect.poll(async()=>(await roomPayloadFromServer()).billingMonths[cycleMonth].people["person:b"].days[`${cycleMonth}-01`]).toBe(false);
        await expect(cycleDay).toHaveAttribute("aria-pressed","false");
        await resident.locator("#billMonth").fill(billMonth);
        await resident.locator("#billMonth").dispatchEvent("change");
        await resident.locator("#billMonth").fill(cycleMonth);
        await resident.locator("#billMonth").dispatchEvent("change");
        await expect(cycleDay).toHaveAttribute("aria-pressed","false");
      }
    }

    await manager.goto(base+"/#billing");
    await manager.locator("#billMonth").fill(billMonth);
    await manager.locator("#billMonth").dispatchEvent("change");
    await expect(manager.locator("#billMonth")).toHaveValue(billMonth);
    await expect(manager.locator("#billingTable")).toContainText("6.000");
    const personA=manager.locator('#billPeopleList [data-person="a"]');
    if(hasTouch)await personA.tap();else await personA.click();
    await expect(manager.locator("#calendarPersonTitle")).toHaveText("Lịch ở của An");
    const secondDay=manager.locator(`[data-billing-date="${billMonth}-02"]`);
    await activate(manager.locator("#billRangePanel summary"));
    await manager.locator("#stayFrom").fill(`${billMonth}-02`);
    await manager.locator("#stayTo").fill(`${billMonth}-02`);
    await activate(manager.locator("#markStayButton"));
    await expect(secondDay).toHaveAttribute("aria-pressed","true");
    await expect.poll(async()=>{
      const bill=(await roomPayloadFromServer()).billingMonths[billMonth];
      return bill.people["person:a"].days["2"];
    }).toBe(true);
    await clickDuringSync(secondDay,hasTouch,false);
    await expect(secondDay).toHaveAttribute("aria-pressed","false");
    await expect.poll(async()=>{
      const bill=(await roomPayloadFromServer()).billingMonths[billMonth];
      return bill.people["person:a"].days["2"]===true;
    }).toBe(false);
    await manager.locator("#billCloseButton").evaluate(button=>button.scrollIntoView({block:"center",behavior:"instant"}));
    await manager.locator("#billCloseButton").press("Enter");
    await expect(manager.locator("#billingDecisionModal")).toBeVisible();
    await activate(manager.locator("#billingDecisionSave"));
    await expect.poll(async()=>{
      const payload=await roomPayloadFromServer();
      return payload.billingMonths[billMonth].closedDaysVersion;
    }).toBe(1);
    await resident.goto(base+"/#home");
    await expect(resident.locator("#homePaymentBanner")).toBeVisible();
    await expect(resident.locator("#homePaymentLink")).toHaveAttribute("data-billing-month",billMonth);
    await expect(resident.locator("#homePaymentAmount")).not.toHaveText("0 đ");
    await resident.locator("#notificationButton").click();
    await expect(resident.locator("#noticeList [data-open-notice]")).toHaveCount(1);
    await expect(resident.locator("#noticeList")).toContainText("Kỳ điện nước vừa chốt");
    await activate(resident.locator("#noticeMarkAll"));
    await expect(resident.locator("#noticeList")).toContainText("Không có thông báo mới");
    await resident.locator('[data-close=noticeModal]').click();
    await activate(resident.locator("#homePaymentLink"));
    await expect(resident.locator("#billMonth")).toHaveValue(billMonth);
    await expect(manager.locator("#billingDecisionModal")).toBeHidden();
    await manager.locator('[data-payment="b"]').evaluate(button=>button.scrollIntoView({block:"center",behavior:"instant"}));
    await manager.locator('[data-payment="b"]').press("Enter");
    await manager.locator("#billingDecisionAmount").fill("2500");
    await activate(manager.locator("#billingDecisionSave"));
    await expect(manager.locator("#billingTable")).toContainText("3.500");
    await expect.poll(async()=>{
      const payload=await roomPayloadFromServer();
      return payload.billingMonths[billMonth].people["person:b"].paidAmount;
    }).toBe(2500);

    await manager.goto(base+"/#resources");
    await expect(manager.locator("#authGate")).toBeHidden();
    await activate(manager.locator("#stockForm").locator("..").locator("summary"));
    await manager.locator("#stockForm [name=name]").fill("Nước giặt");
    await manager.locator("#stockForm [name=unit]").fill("chai");
    await manager.locator("#stockForm [name=quantity]").fill("0");
    await activate(manager.locator("#stockForm button[type=submit]"));
    await expect(manager.locator("#stockForm [name=name]")).toHaveValue("");
    await expect(manager.locator("#stockList")).toContainText("Nước giặt");
    await resident.locator("#notificationButton").click();
    await expect(resident.locator("#noticeList")).toContainText("Không có thông báo mới");
    await resident.locator('[data-close=noticeModal]').click();
    await activate(manager.locator("#expenseForm").locator("..").locator("summary"));
    await manager.locator("#expenseForm [name=name]").fill("Mua nước giặt");
    await manager.locator("#expenseForm [name=amount]").fill("10001");
    await manager.locator("#expensePayer").selectOption("a");
    await manager.locator("#expenseStock").selectOption({label:"Nước giặt"});
    await manager.locator("#expenseForm [name=purchaseQuantity]").fill("2");
    await activate(manager.locator("#expenseForm button[type=submit]"));
    await expect(manager.locator("#expenseForm [name=name]")).toHaveValue("");
    await expect(manager.locator("#stockList")).toContainText("2 chai");
    await expect(manager.locator("#roomExpenses")).toContainText("Mua nước giặt");
    await env.withSecurityRulesDisabled(async context=>{
      const {resources}= (await getDocFromServer(doc(context.firestore(),room))).data().payload;
      assert.equal(Object.keys(resources.expenses).length,1);
      assert.equal(Object.values(Object.values(resources.expenses)[0].shares).reduce((a,b)=>a+b),10001);
    });
    const stockBeforeEdit=Object.values((await roomPayloadFromServer()).resources.inventory)[0];
    const originalExpenses=(await roomPayloadFromServer()).resources.expenses;
    const stockRow=manager.locator("#stockList .stock-row").filter({hasText:"Nước giặt"});
    await activate(stockRow.getByRole("button",{name:"Sửa"}));
    await expect(manager.locator("#stockForm [name=quantity]")).toHaveValue("2");
    await manager.locator("#stockForm [name=quantity]").fill("3");
    await manager.locator("#stockForm [name=condition]").fill("Còn nguyên tem");
    await activate(manager.locator("#stockForm button[type=submit]"));
    await expect(stockRow).toContainText("Còn nguyên tem");
    await expect(stockRow).toContainText("3 chai");
    await expect.poll(async()=>(await roomPayloadFromServer()).resources.inventory[stockBeforeEdit.id].condition).toBe("Còn nguyên tem");
    await assert.rejects(manager.evaluate(expected=>realtimeEngine.deleteStock({id:expected.id,expected}),stockBeforeEdit),/vừa thay đổi/i);
    if(name==="chromium"){
      await manager.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
      await manager.waitForFunction(()=>!!navigator.serviceWorker.controller);
      await manager.locator("#stockForm [name=name]").fill("Bản nháp");
      await manager.evaluate(async()=>{await navigator.serviceWorker.register("/sw.js?qa-build=2",{scope:"/"});});
      await expect(manager.locator("#pwaUpdateBanner")).toBeVisible();
      await manager.locator("#pwaUpdateButton").click();
      await expect(manager.locator("#stockForm [name=name]")).toHaveValue("Bản nháp");
      await manager.locator("#stockForm [name=name]").clear();
      await manager.evaluate(()=>{
        window.p708HoldTransaction=true;
        const schedule=currentSchedule(),task=schedule.assignments.find(item=>item.completed&&!item.cut);
        window.p708PendingQA=realtimeEngine.completeTask({
          weekStart:schedule.weekStart,scheduleId:schedule.id,taskId:task.taskId,memberId:task.personId
        });
      });
      await manager.waitForFunction(()=>typeof window.p708ReleaseTransaction==="function");
      await manager.locator("#pwaUpdateButton").click();
      await expect(manager.locator("#toast")).toContainText("Đợi các thay đổi");
      await manager.evaluate(()=>{
        window.p708HoldTransaction=false;
        window.p708ReleaseTransaction();
        return window.p708PendingQA;
      });
      const parallelTab=await manager.context().newPage();
      await parallelTab.goto(base);
      try{
        await manager.locator("#pwaUpdateButton").click();
        await expect(manager.locator("#toast")).toContainText("Đóng các cửa sổ P708 khác");
      }finally{await parallelTab.close();}
      await Promise.all([manager.waitForEvent("framenavigated"),manager.locator("#pwaUpdateButton").click()]);
      await expect(manager.locator("#authGate")).toBeHidden();
      await manager.context().setOffline(true);
      await manager.reload();
      await expect(manager.getByRole("heading",{name:"Chưa có kết nối mạng"})).toBeVisible();
      await manager.context().setOffline(false);
      await manager.reload();
      await expect(manager.locator("#stockList")).toContainText("3 chai");
      if(process.argv.includes("--critical-stress")){
        await runCriticalCleaningStress({env,browser,manager,resident,member,monday,testAccount,login,room,viewport});
      }
    }
    await resident.goto(base+"/#resources");
    await expect(resident.locator("#stockList")).toContainText("Nước giặt");
    await expect(resident.locator("#stockList [data-stock-edit], #stockList [data-stock-delete]")).toHaveCount(0);
    await assert.rejects(resident.evaluate(expected=>realtimeEngine.deleteStock({id:expected.id,expected}),stockBeforeEdit),/trưởng phòng/i);
    const deleteStock=stockRow.getByRole("button",{name:"Xóa"});
    let confirmation="";
    manager.once("dialog",dialog=>{confirmation=dialog.message();return dialog.dismiss();});
    await activate(deleteStock);
    assert.match(confirmation,/Nước giặt/);
    await expect(stockRow).toBeVisible();
    manager.once("dialog",dialog=>dialog.accept());
    await activate(deleteStock);
    await expect(stockRow).toHaveCount(0);
    await expect(resident.locator("#stockList")).not.toContainText("Nước giặt");
    await expect(resident.locator("#roomExpenses")).toContainText("Mua nước giặt");
    const {inventory,expenses}=(await roomPayloadFromServer()).resources;
    assert.equal(inventory[stockBeforeEdit.id],undefined);
    assert.deepEqual(expenses,originalExpenses,"removing stock preserves the linked expense and shares");
    await exerciseBillingClose(manager,activate,admin,member);
    await exerciseCleaningRecreation(manager,resident,activate,member,dateKey(addUtcDays(parseDateKey(monday),28)));
    await resident.locator("#accountButton").click();
    await resident.locator("#signOutButton").click();
    await expect(resident.locator("#googleLoginButton")).toBeVisible();
    await expect(resident.locator("#homeGreeting")).toHaveText("Phòng P708");
    assertBrowserErrors(name,managerErrors);
    assertBrowserErrors(name,residentErrors);
    console.log(`P708 browser QA passed: ${channel||name} (${width}px)`);
    return member;
  } catch(error) {
    for(const context of browser.contexts())for(const page of context.pages()){
      console.error(name,"toast:",await page.locator("#toast").textContent().catch(()=>null),
        "swap waiting:",await page.locator("#sendSwapButton").isDisabled().catch(()=>false));
    }
    await browser.contexts()[0]?.pages()[0]?.screenshot({path:`test-results/p708-${name}-failure.png`}).catch(()=>{});
    throw error;
  } finally {await browser.close();}
}

async function exerciseSharedAttendance(engine,linked){
  const before=await roomPayloadFromServer(),peer=await testAccount("stay-peer","chromium");
  await env.withSecurityRulesDisabled(async context=>{
    const db=context.firestore(),memberId="stay-peer";
    await setDoc(doc(db,room,"access",peer.uid),{active:true,role:"member",memberId,displayName:"Chi Nguyễn",email:peer.email});
    await updateDoc(doc(db,room),new FieldPath("payload","members",memberId),{id:memberId,name:"Chi Nguyễn"},"revision",increment(1));
  });
  const require=createRequire(import.meta.url),firebaseAdmin=require("../functions/node_modules/firebase-admin");
  const adminApp=firebaseAdmin.initializeApp({projectId},"stay-provision-qa");
  const now=new Date("2099-12-28T17:00:00Z"),month="2100-01",date="2099-12-31";
  const options={now,FieldPath:firebaseAdmin.firestore.FieldPath,FieldValue:firebaseAdmin.firestore.FieldValue};
  try{
    const db=adminApp.firestore();
    assert.equal((await provisionCurrentAttendancePeriod(db,options)).status,"preview");
    assert.equal((await roomPayloadFromServer()).billingMonths[month],undefined);
    const provision=()=>provisionCurrentAttendancePeriod(db,{...options,apply:true});
    const statuses=(await Promise.all([provision(),provision()])).map(result=>result.status).sort();
    assert.deepEqual(statuses,["created","unchanged"]);
    const after=await roomPayloadFromServer();
    assert.deepEqual(after.billingMonths[billMonth],before.billingMonths[billMonth]);
    assert.deepEqual(after.billingMonths[month].people["person:b"].days,{});
  }finally{await adminApp.delete();}

  const browser=await engine.launch({channel:process.env.P708_QA_CHROMIUM_CHANNEL});
  try{
    const p1=await browser.newPage({...devices["Pixel 7"],timezoneId:"Pacific/Honolulu"});
    const p2=await browser.newPage({timezoneId:"Asia/Ho_Chi_Minh"});
    await p1.addInitScript(()=>{
      const match=window.matchMedia.bind(window);
      window.matchMedia=media=>{
        const result=match(media);
        if(media==="(display-mode: standalone)")Object.defineProperty(result,"matches",{value:true});
        return result;
      };
    });
    const memberCount=Object.keys((await roomPayloadFromServer()).members).length;
    await Promise.all([login(p1,linked,memberCount),login(p2,peer,memberCount)]);
    const openPeriod=async page=>{
      await page.goto(base+"/#billing");
      await page.locator("#billMonth").fill(month);
      await page.locator("#billMonth").dispatchEvent("change");
    };
    await Promise.all([openPeriod(p1),openPeriod(p2)]);
    await expect(p1.locator("#calendarPersonTitle")).toHaveText("Lịch ở của Bình");
    await expect(p2.locator("#calendarPersonTitle")).toHaveText("Lịch ở của Chi Nguyễn");
    const day=page=>page.locator(`[data-billing-date="${date}"]`);
    await Promise.all([day(p1).tap(),day(p2).click()]);
    const both=async()=>Object.values((await roomPayloadFromServer()).billingMonths[month].people)
      .filter(person=>person.days[date]===true).map(person=>person.memberId).sort();
    await expect.poll(both).toEqual(["b","stay-peer"]);
    for(const page of [p1,p2]){
      await expect(page.locator("#billingRosterPeople")).toContainText("Bình");
      await expect(page.locator("#billingRosterPeople")).toContainText("Chi Nguyễn");
    }
    await expect(p2.locator(`[data-billing-date="${month}-01"]`)).toHaveAttribute("aria-pressed","false");
    await p1.locator("#accountButton").click();
    await p1.locator("#signOutButton").click();
    await expect(p1.locator("#googleLoginButton")).toBeVisible();
    await expect(day(p1)).toBeDisabled();
    await assert.rejects(p1.evaluate(()=>realtimeEngine.saveBillingDays({})),/chưa được cấp quyền/i);
    await login(p1,linked,memberCount);
    await openPeriod(p1);
    await expect(day(p1)).toHaveAttribute("aria-pressed","true");
    assert.deepEqual(await both(),["b","stay-peer"]);
    console.log("Attendance PASS: concurrent member taps, shared roster, year boundary, sign-out and sign-in on Android PWA emulation.");
  }finally{await browser.close();}
}

try {
  await fs.mkdir("test-results",{recursive:true});
  const browsers={chromium:[chromium,1280],firefox:[firefox,820],webkit:[webkit,390]};
  const failures=[];
  const selected=process.argv.slice(2).filter(argument=>!argument.startsWith("--"));
  for(const name of selected.length?selected:Object.keys(browsers)){
    try{
      const member=await exercise(browsers[name][0],name,browsers[name][1]);
      if(name==="chromium"&&!process.argv.some(arg=>["--billing-only","--schedule-only"].includes(arg)))await exerciseSharedAttendance(browsers[name][0],member);
    }
    catch(error){failures.push(error);console.error(`P708 browser QA failed: ${name}`,error.stack||error);}
  }
  if(failures.length)process.exitCode=1;
} finally {await env.cleanup();}
