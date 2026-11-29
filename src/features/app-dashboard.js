async function cleanupAudit(){
  if(!requireAdmin())return;
  if(!confirm("Xóa tất cả nhật ký cũ hơn 30 ngày? Nhật ký trong 30 ngày gần nhất vẫn được giữ."))return;
  try{
    const result=await realtimeEngine?.cleanupAuditLogs(30);
    toast(`Đã dọn ${result?.deletedCount||0} nhật ký cũ`);
    await forceSync();
  }catch(e){toast(e?.message||"Không thể dọn nhật ký",6000);}
}

function relevantTaskSubmissions(){
  return (taskSubmissions||[]).filter(sub=>{
    const schedule=state.schedules.find(s=>s.weekStart===sub.weekStart&&s.id===sub.scheduleId);
    if(!schedule)return false;
    return (schedule.assignments||[]).some(assignment=>submissionMatchesAssignment(sub,schedule,assignment)
      &&(sub.status==="approved"?assignment.completed:!assignment.completed));
  });
}

let personalDutyMarkup="";
function renderPersonalDuty(schedule){
  const memberId=myMemberId(),active=authSession.status==="active",today=P708BillingCycle.roomDateKey();
  const ownTasks=week=>week?.assignments.filter(task=>memberId&&task.personId===memberId&&!task.cut)||[];
  const current=active?ownTasks(schedule):[];
  const next=active?state.schedules.reduce((soonest,week)=>{
    return week.weekStart>today&&ownTasks(week).length&&(!soonest||week.weekStart<soonest.weekStart)?week:soonest;
  },null):null;
  $("#myDutyWeek").textContent=!active?"Đang tải lịch trực…":!memberId?"Tài khoản chưa liên kết với thành viên."
    :!schedule?"Chưa có lịch trực tuần này.":!current.length?"Tuần này bạn không được phân công.":weekRange(schedule.weekStart);
  const list=$("#myDutyTasks");
  const markup=current.map(task=>{
    const report=submissionFor(schedule,task),completed=cleaningCompletionDay(task,report);
    const submitted=report?.status==="submitted"?report.submittedAt?.toMillis?.():null;
    const date=completed||Number.isFinite(submitted)&&P708BillingCycle.roomDateKey(submitted);
    return `<li><b>${esc(task.task)}</b><span>${cleaningTaskStatus(task,report)}${date?` · ${date.split("-").reverse().join("/")}`:""}</span></li>`;
  }).join("");
  if(personalDutyMarkup!==markup){
    list.innerHTML=markup;
    personalDutyMarkup=markup;
  }
  list.hidden=!current.length;
  const shared=state.settings?.cleaningReminder,reminder=$("#myDutyReminder");
  reminder.hidden=!(shared?.weekStart===schedule?.weekStart&&shared?.memberIds?.includes(memberId)&&
    current.some(task=>!task.completed&&!["submitted","approved"].includes(submissionFor(schedule,task)?.status)));
  if(!reminder.hidden)reminder.textContent=`${shared.senderName} nhắc bạn hoàn thành việc trực.`;
  const link=$("#myDutyNext");
  link.hidden=!next;
  if(next){
    link.setAttribute("href",`#${cleaningRoute("mine",next.weekStart)}`);
    link.textContent=`Lượt tiếp theo · ${weekRange(next.weekStart)}`;
  }
  renderMyDutyConnection();
}

function renderMyDutyConnection(){
  const notice=$("#myDutyConnection");
  notice.hidden=authSession.status!=="active"||syncStatus.mode==="online";
  if(!notice.hidden)notice.textContent=syncStatus.mode==="offline"
    ?`${navigator.onLine?"Chưa đồng bộ được":"Mất kết nối"} · đang xem dữ liệu gần nhất.`
    :"Đang đồng bộ lịch trực…";
}

function nextRoomSchedule(today=P708BillingCycle.roomDateKey()){
  return state.schedules.reduce((next,week)=>week.weekStart>today&&(!next||week.weekStart<next.weekStart)?week:next,null);
}

function latestClosedBill(){
  return state.billing.months.reduce((latest,bill)=>bill.closed&&(!latest||bill.month>latest.month)?bill:latest,null);
}

function renderHome(){
  const closed=latestClosedBill(),bill=closed||state.billing.months.reduce((latest,item)=>!latest||item.month>latest.month?item:latest,null);
  const calc=billCalc(bill),schedule=roomScheduleToday(),next=nextRoomSchedule(),myId=myMemberId();
  const mine=myId?calc.people.find(p=>p.memberId===myId):null;
  const balance=person=>{
    if(!person)return 0;
    const due=calc.due[person.id]||0;
    return Math.max(0,due-Math.max(0,Number(person.paidAmount)||0));
  };
  const displayedWeek=schedule?.assignments.some(task=>!task.cut&&!task.completed)?schedule:next||schedule;
  const taskTotal=displayedWeek?.assignments.filter(a=>!a.cut).length||0;
  const taskDone=displayedWeek?.assignments.filter(a=>!a.cut&&a.completed).length||0;
  const present=state.members.filter(m=>state.presence[m.id]!==false).length;
  const unpaidPeople=calc.people.filter(p=>balance(p)>0);
  const validSubmissions=relevantTaskSubmissions();
  const submitted=validSubmissions.filter(s=>s.status==="submitted").length;

  $("#homeDate").textContent=new Intl.DateTimeFormat("vi-VN",{dateStyle:"full",timeZone:"Asia/Ho_Chi_Minh"}).format(new Date());
  const displayName=authSession.access?.displayName||myMember()?.name;
  $("#homeGreeting").textContent=displayName?`P708 · ${displayName}`:"Phòng P708";
  $("#homePresence").innerHTML=state.members.length?state.members.map(member=>`<div class="room-presence"><b>${esc(member.name)}</b><span>${state.presence[member.id]===false?"Vắng":"Có mặt"}</span></div>`).join(""):'<p class="empty">Chưa có thành viên.</p>';
  const activity=isAdmin()?auditLogs.slice(0,4).map(item=>({label:item.summary,at:auditTimeMs(item)})):
    validSubmissions.filter(item=>item.memberId===myId&&item.status==="approved").slice(0,4).map(item=>({label:`Đã xác nhận: ${item.taskName}`,at:item.updatedAt?.toMillis?.()||0}));
  $("#homeActivity").innerHTML=activity.length?activity.map(item=>`<div class="room-presence"><b>${esc(item.label)}</b><span>${item.at?P708BillingCycle.roomDateKey(item.at):""}</span></div>`).join(""):'<p class="empty">Chưa có hoạt động.</p>';
  $("#kpiMembers").textContent=state.members.length;
  $("#kpiPresent").textContent=`${present} có mặt · ${state.members.length-present} vắng`;
  $("#kpiTasks").textContent=`${taskDone}/${taskTotal}`;
  $("#weekTitle").textContent=displayedWeek&&displayedWeek===next?"Lịch trực tuần mới":"Trực nhật tuần này";
  $("#kpiTaskHint").textContent=displayedWeek?weekRange(displayedWeek.weekStart):"Chưa có lịch";
  $("#homeCleaningButton").dataset.cleaningWeek=displayedWeek?.weekStart||"";
  $("#homeWeekProgress").max=taskTotal||1;
  $("#homeWeekProgress").value=taskDone;
  const personalBalance=closed?balance(mine):0;
  const paymentBanner=$("#homePaymentBanner");
  paymentBanner.hidden=authSession.status!=="active"||!personalBalance;
  if(!paymentBanner.hidden){
    $("#homePaymentPeriod").textContent=monthLabel(closed.month);
    $("#homePaymentAmount").textContent=money(personalBalance);
    $("#homePaymentLink").dataset.billingMonth=closed.month;
  }
  const pendingMine=validSubmissions.filter(sub=>myId&&sub.memberId===myId&&sub.status==="submitted").length;
  $("#kpiPending").textContent=isAdmin()?accessRequests.length+submitted:pendingMine;
  $("#kpiPendingHint").textContent=isAdmin()?`${accessRequests.length} tài khoản · ${submitted} việc`:"Việc chờ xác nhận";

  const manager=[];
  if(accessRequests.length)manager.push({
    icon:"👤",title:`${accessRequests.length} yêu cầu tham gia đang chờ`,
    detail:"Mở Tài khoản để duyệt và liên kết đúng thành viên.",action:"account",label:"Duyệt"
  });
  const pendingTasks=validSubmissions.filter(s=>s.status==="submitted");
  if(pendingTasks.length)manager.push({
    icon:"🧹",title:`${pendingTasks.length} công việc chờ xác nhận`,
    detail:"Thành viên đã báo hoàn thành.",action:cleaningRoute("pending",pendingTasks[0].weekStart),label:"Kiểm tra"
  });
  if(closed&&unpaidPeople.length)manager.push({
    icon:"💰",title:`${unpaidPeople.length} người chưa đóng điện nước`,
    detail:monthLabel(closed.month),action:"billing",month:closed.month,label:"Thu tiền"
  });
  if(calc.people.length&&!bill?.closed)manager.push({
    icon:"🔓",title:`${monthLabel(bill.month)} chưa chốt sổ`,
    detail:"Kiểm tra ngày ở và hóa đơn trước khi chốt.",action:"billing",label:"Xem"
  });
  const integrityIssues=typeof reportDataIntegrity==="function"?reportDataIntegrity():[];
  if(integrityIssues.length)manager.unshift({
    icon:"⚠️",title:`${integrityIssues.length} vấn đề dữ liệu cần kiểm tra`,
    detail:integrityIssues.slice(0,2).join(" · "),action:"account",label:"Kiểm tra"
  });

  $("#managerActionList").innerHTML=manager.length
    ?manager.map((item,i)=>`<div class="action-item"><span class="action-icon">${item.icon}</span><span><b>${esc(item.title)}</b><small>${esc(item.detail)}</small></span><button class="btn small soft" data-manager-action="${i}" type="button">${esc(item.label)}</button></div>`).join("")
    :'<div class="empty">Không có việc quản trị cần xử lý.</div>';
  $$('[data-manager-action]').forEach(btn=>btn.addEventListener("click",()=>{
    const item=manager[Number(btn.dataset.managerAction)];
    if(item.action==="account"){renderAccessModal();openModal("accessModal");}
    else{
      if(item.month)setBillMonth(item.month);
      showPage(item.action);
    }
  }));

  renderPersonalDuty(schedule);
  runOptionalFeature("pet-widget",globalThis.P708PetWidget?.refresh);
  runOptionalFeature("utility-chart",globalThis.renderUtilityHeroChart);
  runOptionalFeature("pet-garden",globalThis.renderHomePetGarden);
}
