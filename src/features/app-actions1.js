function cleaningPointsResetThrough(){
  return validDateKey(state.settings?.cleaningPointsResetThrough)?state.settings.cleaningPointsResetThrough:"";
}
function memberCleaningPoints(memberId,beforeWeek="9999-99-99"){
  const options={
    schedules:state.schedules,
    memberId,
    beforeWeek,
    afterWeek:cleaningPointsResetThrough(),
    weights:state.settings.weights
  };
  if(globalThis.P708CleaningFairness?.actualCleaningPoints)return globalThis.P708CleaningFairness.actualCleaningPoints(options);
  return state.schedules
    .filter(s=>s.weekStart<beforeWeek&&(!options.afterWeek||s.weekStart>options.afterWeek))
    .reduce((sum,s)=>sum+s.assignments
      .filter(a=>a.personId===memberId&&!a.cut)
      .reduce((z,a)=>z+(state.settings.weights[a.taskId]??3),0),0);
}
function historicalPoints(memberId,beforeWeek="9999-99-99"){
  const adjustment=P708CleaningFairness.cleaningPointAdjustment(state.settings?.cleaningPointAdjustments?.[memberId]);
  return memberCleaningPoints(memberId,beforeWeek)+adjustment;
}
function formatCleaningPoints(value){
  return new Intl.NumberFormat("vi-VN",{maximumFractionDigits:1}).format(Math.max(0,Number(value)||0));
}
async function resetAllCleaningPoints(){
  if(!requireAdmin())return;
  const latestWeek=state.schedules.reduce((latest,s)=>s.weekStart>latest?s.weekStart:latest,"");
  const hasAdjustment=Object.values(state.settings?.cleaningPointAdjustments||{}).some(value=>Number(value)>0);
  if(!latestWeek&&!hasAdjustment)return toast("Chưa có điểm trực nhật để reset");
  if(!confirm("Reset điểm trực nhật của tất cả thành viên về 0? Lịch sử phân công vẫn được giữ lại."))return;
  if(latestWeek)state.settings.cleaningPointsResetThrough=latestWeek;
  state.settings.cleaningPointsResetAt=nowIso();
  state.settings.cleaningPointAdjustments={};
  await persist("Đã reset điểm trực nhật",{
    action:"RESET_CLEANING_POINTS",
    summary:latestWeek?`Reset điểm trực nhật của tất cả thành viên qua tuần ${latestWeek}`:"Reset điểm cộng trực nhật của tất cả thành viên"
  });
}
function addMember(){
  if(!requireAdmin())return;
  const input=$("#cleanMemberName"),name=input.value.trim().replace(/\s+/g," ");
  if(!name)return toast("Nhập tên thành viên");
  if(name.length>80)return toast("Tên thành viên quá dài");
  if(state.members.some(m=>m.name.toLowerCase()===name.toLowerCase()))return toast("Tên này đã có");
  const t=nowIso(),m={id:uid(),name,createdAt:t,updatedAt:t};
  state.members.push(m);state.presence[m.id]=true;input.value="";
  persist("Đã thêm thành viên",{action:"ADD_MEMBER",summary:`Thêm thành viên ${name}`,targetMemberId:m.id});
}
function removeMember(memberId){
  if(!requireAdmin())return;
  const member=state.members.find(m=>m.id===memberId);
  if(!member)return;
  const linked=(accessAccounts||[]).filter(x=>x.memberId===memberId);
  if(linked.length)return toast(`${member.name} còn ${linked.length} tài khoản đang liên kết. Hãy gỡ/đổi liên kết trong Tài khoản trước.`,6000);
  if(!confirm(`Xóa ${member.name} khỏi danh sách thành viên? Dữ liệu hóa đơn cũ vẫn được giữ.`))return;
  state.members=state.members.filter(m=>m.id!==memberId);
  delete state.presence[memberId];
  persist("Đã xóa thành viên",{action:"REMOVE_MEMBER",summary:`Xóa thành viên ${member.name}`,targetMemberId:memberId});
}
let savingCleaningPresence=false;
async function saveCleaningPresence(memberId,present){
  if(savingCleaningPresence)return;
  if(!realtimeEngine)return toast("Chưa kết nối Firebase.");
  const schedule=currentSchedule();
  savingCleaningPresence=true;
  try{
    const changed=await realtimeEngine.setCleaningPresence({memberId,present,weekStart:schedule?.weekStart,scheduleId:schedule?.id,tasks:TASKS});
    const status=memberId?(present?"Đã đánh dấu có mặt":"Đã đánh dấu vắng"):"Đã đánh dấu tất cả có mặt";
    toast(changed?`${status} · Đã tự điều chỉnh ${changed} việc trực`:status);
  }catch(error){toast(error?.message||"Không thể lưu trạng thái có mặt.",5000);}
  finally{savingCleaningPresence=false;}
}
function togglePresence(memberId){
  if(!canEditMember(memberId))return toast("Bạn chỉ được chỉnh trạng thái của chính mình");
  const member=state.members.find(m=>m.id===memberId),next=state.presence[memberId]===false;
  if(!member)return toast("Không tìm thấy thành viên");
  if(!next&&!confirm(`Đánh dấu ${isAdmin()?member.name:"bạn"} vắng?`))return;
  if(isAdmin())return saveCleaningPresence(memberId,next);
  state.presence[memberId]=next;
  persist(next?"Đã đánh dấu có mặt":"Đã đánh dấu vắng",{
    action:"UPDATE_PRESENCE",summary:`${member.name}: ${next?"Có mặt":"Vắng"}`,targetMemberId:memberId
  });
}
function setAllPresent(){
  if(!requireAdmin())return;
  return saveCleaningPresence(null,true);
}
async function sendCleaningReminder(){
  if(!requireAdmin())return;
  const schedule=currentSchedule();
  if(!schedule)return toast("Chưa có lịch để nhắc");
  const pending=(schedule.assignments||[]).filter(assignment=>{
    if(!assignment?.personId||assignment.cut||assignment.completed)return false;
    const submission=submissionFor(schedule,assignment);
    return submission?.status!=="submitted"&&submission?.status!=="approved";
  });
  const memberIds=[...new Set(pending.map(assignment=>assignment.personId))];
  if(!memberIds.length)return toast("Không có thành viên nào còn việc cần nhắc");
  const names=memberIds.map(id=>state.members.find(member=>member.id===id)?.name).filter(Boolean);
  const preview=names.length<=4?names.join(", "):`${names.slice(0,4).join(", ")} và ${names.length-4} người khác`;
  if(!confirm(`Gửi nhắc việc trực tuần này tới ${preview||memberIds.length+" thành viên"}?`))return;
  state.settings.cleaningReminder={
    id:uid(),createdAt:nowIso(),weekStart:schedule.weekStart,memberIds,
    senderName:String(authSession.access?.displayName||authSession.user?.displayName||"Trưởng phòng").trim().slice(0,80)||"Trưởng phòng"
  };
  await persist(`Đã nhắc ${memberIds.length} thành viên`,{
    action:"SEND_CLEANING_REMINDER",
    summary:`Nhắc ${memberIds.length} thành viên hoàn thành việc trực tuần ${schedule.weekStart}`
  });
}
let schedulePreview=null;

function suggestReplacements(schedule){
  const needing=schedule.assignments.filter(a=>!a.cut&&!a.completed&&a.personId&&state.presence[a.personId]===false);
  if(!needing.length)return {};
  const fixed=Object.fromEntries(schedule.assignments.filter(a=>!needing.includes(a)).map(a=>[a.taskId,a.cut?null:a.personId]));
  const proposal=P708CleaningFairness.proposeCleaningSchedule({
    members:state.members,presence:state.presence,tasks:TASKS,schedules:state.schedules,week:schedule.weekStart,
    weights:state.settings.weights,adjustments:state.settings.cleaningPointAdjustments,resetThrough:cleaningPointsResetThrough(),fixed
  });
  return Object.fromEntries(needing.map(a=>[a.taskId,proposal.find(item=>item.taskId===a.taskId&&!item.cut)?.personName||""]));
}
function createSchedule(){
  if(!requireAdmin())return;
  const week=$("#cleanWeek").value;
  if(!P708BillingCycle.parseDateKey(week))return toast("Chọn tuần bắt đầu");
  if(state.schedules.some(s=>s.weekStart===week))return toast("Tuần này đã có lịch.");
  const assignments=P708CleaningFairness.proposeCleaningSchedule({
    members:state.members,presence:state.presence,tasks:TASKS,schedules:state.schedules,week,
    weights:state.settings.weights,adjustments:state.settings.cleaningPointAdjustments,resetThrough:cleaningPointsResetThrough()
  });
  if(!assignments.length)return toast("Không có thành viên có mặt");
  const present=state.members.filter(m=>state.presence[m.id]!==false);
  schedulePreview={week,assignments,tombstone:clone(state._sync?.deletedSchedules?.[week]||null),actor:authSession.user?.uid};
  $("#schedulePreviewTitle").textContent=weekRange(week);
  $("#schedulePreviewFields").innerHTML=assignments.map(a=>{
    const reason=a.reason.kind==="proposal"
      ? `${formatCleaningPoints(a.reason.load)} điểm xếp lịch · Lần trực gần nhất: ${a.reason.lastAny||"chưa có"}`
      : "Được miễn trong tuần này";
    const options=present.map(m=>`<option value="${esc(m.id)}" ${m.id===a.personId?"selected":""}>${esc(m.name)}</option>`).join("");
    return `<label class="field schedule-preview-field"><b>${esc(a.task)}</b><select data-preview-task="${esc(a.taskId)}"><option value="">Tạm miễn</option>${options}</select><small>${esc(reason)}</small></label>`;
  }).join("");
  openModal("schedulePreviewModal");
}

async function confirmSchedule(){
  const preview=schedulePreview;
  if(!requireAdmin()||!preview||preview.actor!==authSession.user?.uid)return;
  const {week,tombstone}=preview;
  if(state.schedules.some(s=>s.weekStart===week))return toast("Tuần này vừa có lịch trên thiết bị khác.");
  const assignments=preview.assignments.map(a=>{
    const selected=$(`[data-preview-task="${a.taskId}"]`).value;
    if((a.personId||"")===selected)return a.cut?{...a,autoAbsence:true}:a;
    const member=state.members.find(m=>m.id===selected);
    return {...a,personId:selected||null,personName:member?.name||"Tạm cắt",cut:!selected,reason:{kind:selected?"fixed":"exempt"}};
  });
  if(assignments.some(a=>a.personId&&(!state.members.some(m=>m.id===a.personId)||state.presence[a.personId]===false)))return toast("Danh sách có mặt đã đổi. Hãy tạo đề xuất mới.");
  const absent=state.members.filter(m=>state.presence[m.id]===false);
  const t=nowIso(),schedule={
    id:uid(),weekStart:week,createdAt:t,updatedAt:t,checklistVersion:1,assignments,
    absentNames:absent.map(m=>m.name),absentMemberIds:absent.map(m=>m.id),
    fairnessPolicy:{longAbsenceMinWeeks:2,longAbsenceCredit:"present_average_load",version:2}
  };
  if(state._sync?.deletedSchedules)delete state._sync.deletedSchedules[week];
  state.schedules.push(schedule);
  state.schedules.sort((a,b)=>a.weekStart.localeCompare(b.weekStart));
  ui.cleaningWeek=week;
  ui.selectedScheduleId=schedule.id;
  schedulePreview=null;closeModal("schedulePreviewModal");
  const saved=await persist("Đã xác nhận lịch trực",{action:"CREATE_SCHEDULE",summary:`Tạo lịch tuần ${week}`,week,tombstone});
  showPage(cleaningRoute(ui.cleaningView,saved?week:null),{replace:true,scroll:false});
}
function selectSchedule(scheduleId){
  const schedule=state.schedules.find(item=>item.id===scheduleId);
  if(schedule)showPage(cleaningRoute(ui.cleaningView,schedule.weekStart),{scroll:false});
}
async function deleteSchedule(){
  if(!requireAdmin())return;
  const s=currentSchedule();
  if(!s)return toast("Chưa có lịch");
  if(!confirm(`Xóa lịch ${weekRange(s.weekStart)}?`))return;
  const weekStart=s.weekStart;
  state.schedules=state.schedules.filter(x=>x.id!==s.id);
  ui.selectedScheduleId=null;
  const ok=await persist("Đã xóa lịch",{action:"DELETE_SCHEDULE",summary:`Xóa lịch tuần ${weekStart}`});
  if(ok)await realtimeEngine?.deleteTaskSubmissionsForWeek(weekStart,s.id).catch(()=>{});
}
let manualDraft=null;
function openManual(){
  if(!requireAdmin())return;
  const schedule=currentSchedule();
  if(!schedule)return toast("Hãy tạo lịch trước");
  manualDraft={actor:authSession.user?.uid,weekStart:schedule.weekStart,scheduleId:schedule.id};
  $("#manualFields").innerHTML=schedule.assignments.map(assignment=>{
    const task=TASKS.find(item=>item.id===assignment.taskId);
    const personId=assignment.cut?"":assignment.personId||"";
    const report=submissionFor(schedule,assignment);
    const protectedTask=assignment.completed||["submitted","approved"].includes(report?.status);
    const people=state.members.map(member=>`<option value="${esc(member.id)}"${member.id===personId?" selected":""}>${esc(member.name)}</option>`).join("");
    const former=personId&&!state.members.some(member=>member.id===personId)?`<option value="${esc(personId)}" selected>${esc(assignment.personName)}</option>`:"";
    return `<label class="field"><span>${task?.emoji||""} ${esc(assignment.task)}</span><select data-manual-task="${esc(assignment.taskId)}" data-current-person="${esc(personId)}" ${protectedTask?"disabled":""}><option value="">Tạm miễn</option>${former}${people}</select>${protectedTask?`<small>${assignment.completed?"Đã xác nhận · yêu cầu làm lại để đổi người":"Có báo cáo · xử lý trước khi đổi người"}</small>`:""}</label>`;
  }).join("");
  $("#manualWeek").textContent=weekRange(schedule.weekStart);
  openModal("manualModal");
}
async function saveManual(){
  const draft=manualDraft,button=$("#saveManualScheduleButton");
  if(!requireAdmin()||!draft||draft.actor!==authSession.user?.uid||button.disabled)return;
  const {weekStart,scheduleId}=draft;
  const changes=$$("#manualFields [data-manual-task]:enabled")
    .filter(select=>select.value!==select.dataset.currentPerson)
    .map(select=>({taskId:select.dataset.manualTask,previousPersonId:select.dataset.currentPerson||null,memberId:select.value||null}));
  if(!changes.length){closeModal("manualModal");return;}
  if(!realtimeEngine)return toast("Chưa kết nối Firebase.");
  button.disabled=true;
  try{
    await realtimeEngine.editScheduleAssignments({weekStart,scheduleId,changes});
    if(manualDraft===draft)closeModal("manualModal");
    toast("Đã lưu phân công");
  }catch(error){toast(error?.message||"Không thể lưu phân công.");}
  finally{button.disabled=false;}
}
const CHECK_ITEMS={
  lavabo:"Rửa lavabo và bồn cầu",san:"Chà sàn và làm sạch miệng cống",quet:"Quét sạch góc phòng và lối đi",
  lau:"Lau sàn phòng và ban công",tham:"Giặt sạch thảm",rac:"Chà các vết bẩn trên tường"
};
let checklistDraft=null;
function openChecklist(index){
  const schedule=currentSchedule(),assignment=schedule?.assignments[index];
  if(!assignment||assignment.personId!==myMemberId()||assignment.cut||assignment.completed)return;
  checklistDraft={scheduleId:schedule.id,taskId:assignment.taskId,memberId:assignment.personId,actor:authSession.user?.uid};
  $("#checklistTitle").textContent=assignment.task;
  $("#checklistTaskLabel").textContent=CHECK_ITEMS[assignment.taskId]||assignment.task;
  $("#taskChecklistForm").reset();
  openModal("taskChecklistModal");
}
async function confirmChecklist(event){
  event.preventDefault();
  const draft=checklistDraft,schedule=currentSchedule();
  if(!draft||draft.actor!==authSession.user?.uid||draft.memberId!==myMemberId()||schedule?.id!==draft.scheduleId)
    return toast("Lịch hoặc tài khoản đã thay đổi. Hãy mở lại công việc.");
  const index=schedule.assignments.findIndex(item=>item.taskId===draft.taskId&&item.personId===draft.memberId);
  const checks=new FormData(event.currentTarget).getAll("check");
  if(index<0)return toast("Phân công đã thay đổi. Hãy kiểm tra lại lịch.");
  if(checks.length!==2)return;
  const button=event.currentTarget.querySelector('[type="submit"]');
  if(button.disabled)return;
  button.disabled=true;
  try{
    if(await submitTask(index,"submitted",checks)&&checklistDraft===draft){
      checklistDraft=null;closeModal("taskChecklistModal");
    }
  }finally{button.disabled=false;}
}
async function submitTask(index,status="submitted",checks=[]){
  if(!navigator.onLine)return toast("Đang ngoại tuyến · hãy kết nối mạng trước khi báo hoàn thành",5000);
  const s=currentSchedule(),a=s?.assignments?.[index];
  if(!s||!a||a.cut||a.completed)return;
  if(a.personId!==myMemberId())return toast("Bạn chỉ được báo hoàn thành việc của mình");
  const existing=submissionFor(s,a);
  if(existing?.status==="submitted")return toast("Công việc này đã báo hoàn thành và đang chờ xác nhận");
  if(existing?.status==="approved")return toast("Công việc đã được xác nhận");
  try{
    if(!realtimeEngine)throw new Error("Chưa kết nối Firebase. Hãy thử lại.");
    toast("Đang lưu công việc…");
    await realtimeEngine.submitTask({scheduleId:s.id,weekStart:s.weekStart,taskId:a.taskId,taskName:a.task,memberId:a.personId,status,checks});
    toast(status==="in_progress"?"Đã bắt đầu công việc":"Đã báo hoàn thành, chờ trưởng phòng xác nhận");
    return true;
  }catch(e){toast(e?.message||"Không thể báo hoàn thành");}
}
let swapDraft=null;
function openTaskSwap(index){
  const schedule=currentSchedule(),own=schedule?.assignments[index],memberId=myMemberId();
  if(!own||!memberId||own.personId!==memberId||own.cut||own.completed)return;
  const candidates=schedule.assignments.filter(a=>!a.cut&&!a.completed&&a.personId&&a.personId!==memberId&&state.presence[a.personId]!==false);
  if(!candidates.length)return toast("Không có việc phù hợp để đổi.");
  swapDraft={scheduleId:schedule.id,weekStart:schedule.weekStart,taskId:own.taskId,actor:authSession.user.uid};
  $("#swapTaskTitle").textContent=`Đổi việc: ${own.task}`;
  $("#swapTaskOther").replaceChildren(...candidates.map(a=>new Option(`${a.task} · ${a.personName}`,a.taskId)));
  $("#swapTaskOther").value=candidates[0].taskId;
  openModal("swapTaskModal");
}
async function sendTaskSwap(){
  const selected=swapDraft,otherTaskId=$("#swapTaskOther").value;
  if(!selected||authSession.user?.uid!==selected.actor)return;
  const other=state.schedules.find(s=>s.id===selected.scheduleId)?.assignments.find(a=>a.taskId===otherTaskId);
  if(!other?.personId)return toast("Lịch đã thay đổi.");
  $("#sendSwapButton").disabled=true;
  try{
    await realtimeEngine.requestTaskSwap({...selected,otherTaskId,otherMemberId:other.personId});
    closeModal("swapTaskModal");swapDraft=null;toast("Đã gửi yêu cầu đổi việc");
  }catch(e){toast(e.code==="permission-denied"?"Yêu cầu đã tồn tại hoặc phân công đã thay đổi.":e.message);}
  finally{$("#sendSwapButton").disabled=false;}
}
const pendingTaskReviews=new Set();
async function reviewTask(index,approved,button){
  if(!requireAdmin())return;
  const s=currentSchedule(),a=s?.assignments?.[index];
  if(!s||!a)return;
  const sub=submissionFor(s,a);
  if(!sub||sub.status!=="submitted")return toast("Không có báo hoàn thành đang chờ");
  const [seconds,nanoseconds]=String(button.dataset.reviewVersion||"").split(":").map(Number);
  const reviewKey=button.dataset.reviewId;
  if(pendingTaskReviews.has(reviewKey))return;
  pendingTaskReviews.add(reviewKey);
  const controls=button.closest(".task-actions").querySelectorAll("button");
  controls.forEach(control=>control.disabled=true);
  try{
    if(!realtimeEngine)throw new Error("Chưa kết nối Firebase. Hãy thử lại.");
    toast("Đang lưu xác nhận…");
    await realtimeEngine.reviewTask({
      submissionId:button.dataset.reviewId,expectedSubmittedAt:{seconds,nanoseconds},
      status:approved?"approved":"rejected",note:approved?"Đã xác nhận":"Yêu cầu làm lại"
    });
    toast(approved?"Đã xác nhận công việc":"Đã yêu cầu làm lại");
  }catch(e){toast(e?.message||"Không thể cập nhật xác nhận");}
  finally{pendingTaskReviews.delete(reviewKey);controls.forEach(control=>control.disabled=false);}
}
async function adminCompleteTask(index){
  if(!requireAdmin())return;
  const s=currentSchedule(),a=s?.assignments?.[index];
  if(!s||!a||a.cut||a.completed)return;
  const sub=submissionFor(s,a);
  if(sub?.status==="submitted")return toast("Thành viên đang chờ xác nhận. Hãy dùng Xác nhận hoặc Làm lại.");
  try{
    if(!realtimeEngine)throw new Error("Chưa kết nối Firebase. Hãy thử lại.");
    toast("Đang lưu công việc…");
    await realtimeEngine.completeTask({weekStart:s.weekStart,scheduleId:s.id,taskId:a.taskId,memberId:a.personId});
    toast("Đã đánh dấu hoàn thành");
  }catch(error){toast(error?.message||"Không thể đánh dấu. Hãy thử lại.",5000);}
}
async function reopenCompletedTask(index,button){
  if(!requireAdmin())return;
  const schedule=currentSchedule(),task=schedule?.assignments[index];
  if(!task?.completed||task.cut||!task.personId)return;
  if(!confirm(`Yêu cầu ${task.personName} làm lại “${task.task}”? Xác nhận hiện tại sẽ được gỡ.`))return;
  const key=`${schedule.id}:${task.taskId}:${task.personId}`;
  if(pendingTaskReviews.has(key))return;
  pendingTaskReviews.add(key);button.disabled=true;
  try{
    await realtimeEngine.reopenTask({weekStart:schedule.weekStart,scheduleId:schedule.id,taskId:task.taskId,
      memberId:task.personId,expectedScheduleUpdatedAt:button.dataset.scheduleVersion});
    toast("Đã yêu cầu làm lại công việc.");
  }catch(error){toast(error?.message||"Không thể yêu cầu làm lại.");}
  finally{pendingTaskReviews.delete(key);button.disabled=false;}
}
function scheduleText(){
  const s=currentSchedule();
  if(!s)return "";
  return [
    "📌 LỊCH TRỰC NHẬT",
    `🗓️ ${weekRange(s.weekStart)}`,
    s.absentNames?.length?`🚫 Vắng: ${s.absentNames.join(", ")}`:"✅ Tất cả có mặt",
    "",
    ...s.assignments.map(a=>`${TASKS.find(t=>t.id===a.taskId)?.emoji||"•"} ${a.task}: ${a.personName}${a.completed?" ✅":""}`)
  ].join("\n");
}
async function copyText(text,message){
  if(!text)return toast("Không có nội dung");
  try{await navigator.clipboard.writeText(text);toast(message);}
  catch{
    const t=document.createElement("textarea");t.value=text;document.body.appendChild(t);t.select();
    document.execCommand("copy");t.remove();toast(message);
  }
}
