const noticeInFlight=new Set();

function noticeStorageKey(){
  return authSession.status==="active"&&authSession.user?.uid?`P708_NOTICE_V1_${authSession.user.uid}`:null;
}
function noticePreferences(key){
  try{
    const prefs=JSON.parse(storageGet(key)||"null");
    return {read:Array.isArray(prefs?.read)?prefs.read.filter(item=>typeof item==="string"):[],local:!!prefs?.local};
  }catch{return {read:[],local:false};}
}
function roomNotices(){
  if(authSession.status!=="active")return [];
  const result=[],memberId=myMemberId(),today=P708BillingCycle.roomDateKey();
  const next=nextRoomSchedule(today),schedule=next||roomScheduleToday();
  if(schedule&&(next||schedule.assignments.some(task=>!task.cut&&!task.completed))){
    const ownTasks=schedule.assignments.filter(task=>memberId&&task.personId===memberId&&!task.cut).length;
    result.push({
      id:`schedule:${schedule.id}`,icon:"calendar-week",title:"Lịch trực tuần mới",
      body:`${weekRange(schedule.weekStart)}${ownTasks?` · ${ownTasks} việc của bạn`:""}`,
      route:cleaningRoute(!isAdmin()&&ownTasks?"mine":"all",schedule.weekStart)
    });
  }
  const bill=latestClosedBill();
  if(bill){
    const closedDay=bill.closedAt&&P708BillingCycle.roomDateKey(bill.closedAt);
    const earliest=P708BillingCycle.dateKey(P708BillingCycle.addUtcDays(P708BillingCycle.parseDateKey(today),-30));
    const recent=closedDay?closedDay>=earliest:bill.month===P708BillingCycle.currentPeriodMonth();
    if(recent&&(isAdmin()||bill.people.some(person=>memberId&&person.memberId===memberId))){
      result.push({id:`billing:${bill.month}`,icon:"receipt-cutoff",title:"Kỳ điện nước vừa chốt",body:monthLabel(bill.month),route:"billing",month:bill.month});
    }
  }
  return result;
}
function unreadRoomNotices(prefs){
  return roomNotices().filter(item=>!prefs.read.includes(item.id)&&
    !(item.month&&prefs.read.some(id=>id.startsWith(`${item.id}:`))));
}
function renderNotificationCenter(){
  const key=noticeStorageKey(),prefs=noticePreferences(key),unread=unreadRoomNotices(prefs);
  $("#noticeCount").textContent=unread.length?String(unread.length):"";
  $("#notificationButton").setAttribute("aria-label",unread.length?`Thông báo, ${unread.length} chưa đọc`:"Thông báo");
  $("#noticeActions").hidden=!unread.length;
  $("#noticeLocal").checked=prefs.local;
  $("#noticeLocal").closest("label").hidden=typeof globalThis.Notification?.requestPermission!=="function";
  if($("#noticeModal").classList.contains("show")){
    const list=$("#noticeList");
    const markup=unread.length?unread.map(item=>`<button class="btn notice-entry" data-open-notice="${esc(item.id)}" type="button"><i class="bi bi-${item.icon}" aria-hidden="true"></i><span><b>${esc(item.title)}</b><small>${esc(item.body)}</small></span></button>`).join(""):'<p class="empty">Không có thông báo mới.</p>';
    if(list.innerHTML!==markup)list.innerHTML=markup;
  }
  if(key&&prefs.local&&window.Notification?.permission==="granted"&&syncStatus.mode==="online"){
    for(const item of unread)void notifyLocally(key,item);
  }
}
function saveNoticePreferences(key,prefs){
  if(key&&key===noticeStorageKey())storageSet(key,JSON.stringify(prefs));
  renderNotificationCenter();
}
function markNoticesRead(key,prefs,items){
  saveNoticePreferences(key,{...prefs,read:[...new Set([...prefs.read,...items.map(item=>item.id)])].slice(-200)});
}
async function notifyLocally(key,item){
  const tag=`${key}_shown_${item.id}`;
  if(storageGet(tag)||noticeInFlight.has(tag))return;
  noticeInFlight.add(tag);
  try{
    const registration=await navigator.serviceWorker?.getRegistration();
    if(key!==noticeStorageKey()||!unreadRoomNotices(noticePreferences(key)).some(notice=>notice.id===item.id))return;
    if(registration?.active)await registration.showNotification("P708 · "+item.title,{body:item.body,tag,icon:"./icons/icon-192.png",data:{url:`./#${item.route}`}});
    else new Notification("P708 · "+item.title,{body:item.body,tag});
    storageSet(tag,"1");
  }catch{}finally{noticeInFlight.delete(tag);}
}
function bindNotificationCenter(){
  $("#notificationButton").addEventListener("click",()=>{openModal("noticeModal");renderNotificationCenter();});
  $("#noticeList").addEventListener("click",event=>{
    const id=event.target.closest("[data-open-notice]")?.dataset.openNotice;
    const key=noticeStorageKey(),prefs=noticePreferences(key);
    const item=id&&unreadRoomNotices(prefs).find(notice=>notice.id===id);
    if(!key||!item)return;
    markNoticesRead(key,prefs,[item]);
    closeModal("noticeModal");
    if(item.month)setBillMonth(item.month);
    showPage(item.route);
  });
  $("#noticeMarkAll").addEventListener("click",()=>{
    const key=noticeStorageKey(),prefs=noticePreferences(key);
    if(key){
      markNoticesRead(key,prefs,unreadRoomNotices(prefs));
      $('#noticeModal [data-close="noticeModal"]').focus();
    }
  });
  $("#noticeLocal").addEventListener("change",async event=>{
    const key=noticeStorageKey();
    let enabled=event.target.checked;
    if(enabled){
      try{enabled=typeof globalThis.Notification?.requestPermission==="function"&&await Notification.requestPermission()==="granted";}
      catch{enabled=false;}
    }
    if(key!==noticeStorageKey())return;
    if(event.target.checked&&!enabled)toast("Trình duyệt chưa cấp quyền thông báo.");
    saveNoticePreferences(key,{...noticePreferences(key),local:enabled});
  });
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)renderNotificationCenter();});
}
