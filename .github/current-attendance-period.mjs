import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {addUtcDays,currentPeriodMonth,cycleBounds,dateKey,parseDateKey,resolveCycleBounds,roomDateKey} from "../src/core/billing-cycle-period.js";

export function planCurrentAttendancePeriod(payload,now=new Date()){
  const month=currentPeriodMonth(now),today=roomDateKey(now),bills=payload?.billingMonths||{};
  if(!month||bills[month])return null;
  const defaults=cycleBounds(month);
  let {start,end}=defaults;
  for(const [existingMonth,bill] of Object.entries(bills)){
    if(!["28-27","29-28"].includes(bill?.cycleMode))continue;
    const range=resolveCycleBounds(existingMonth,bill.cycleStart,bill.cycleEnd);
    if(!range)continue;
    if(range.start<=today&&today<=range.end)return null;
    if(range.end>=start&&range.end<today)start=dateKey(addUtcDays(parseDateKey(range.end),1));
    if(range.start<=end&&range.start>today)end=dateKey(addUtcDays(parseDateKey(range.start),-1));
  }
  const roster=Object.entries(payload?.members||{});
  if(!roster.length)return null;
  if(roster.some(([id,member])=>member?.id!==id||typeof member.name!=="string"||!member.name.trim())){
    throw new Error("Room member IDs or names need review before creating the period.");
  }
  const stamp=now.toISOString();
  return {
    id:`attendance-${month}`,month,cycleMode:"28-27",cycleRule:"29-28",dayMode:"date",
    cycleStart:start,cycleEnd:end,cycleCustomized:start!==defaults.start||end!==defaults.end,
    electricity:0,water:0,closed:false,createdAt:stamp,updatedAt:stamp,
    people:Object.fromEntries(roster.map(([id,member])=>[`person:${id}`,{
      id,memberId:id,name:member.name,days:{},daysShared:true,paid:false,paidAmount:0,updatedAt:stamp
    }]))
  };
}

export async function provisionCurrentAttendancePeriod(db,{FieldPath,FieldValue,apply=false,now=new Date()}){
  const room=db.doc("rooms/P708");
  return db.runTransaction(async tx=>{
    const snapshot=await tx.get(room);
    if(!snapshot.exists)throw new Error("Room P708 is missing.");
    const data=snapshot.data(),bill=planCurrentAttendancePeriod(data.payload,now);
    if(!bill)return {status:"unchanged",month:currentPeriodMonth(now)};
    if(apply){
      tx.update(room,new FieldPath("payload","billingMonths",bill.month),bill,
        "revision",FieldValue.increment(1),"updatedAt",FieldValue.serverTimestamp());
    }
    return {status:apply?"created":"preview",month:bill.month,start:bill.cycleStart,end:bill.cycleEnd,members:Object.keys(bill.people).length};
  });
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const require=createRequire(import.meta.url),admin=require("../functions/node_modules/firebase-admin");
  const apply=process.argv.includes("--apply");
  const emulator=process.env.FIRESTORE_EMULATOR_HOST;
  if(apply&&!emulator&&process.env.P708_ATTENDANCE_PRODUCTION!=="true")throw new Error("Use the production workflow to apply.");
  admin.initializeApp({projectId:emulator?"demo-p708-production-audit":"p708-room-manager"});
  const {FieldPath,FieldValue}=admin.firestore;
  const result=await provisionCurrentAttendancePeriod(admin.firestore(),{FieldPath,FieldValue,apply});
  console.log(JSON.stringify(result));
}
