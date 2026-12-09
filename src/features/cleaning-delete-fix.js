(()=>{
  let deletingWeek=false;
  const baseToSyncShape=toSyncShape;
  const baseFromSyncShape=fromSyncShape;

  // Giữ tombstone trong shape đồng bộ và loại mọi lịch đã bị xóa trước khi đưa
  // dữ liệu server vào state. Đây là chốt chặn chống snapshot/device cũ resurrect.
  toSyncShape=function(source=state){
    const shape=baseToSyncShape(source);
    shape._sync=clone(source?._sync||{});
    shape._sync.deletedSchedules=clone(shape._sync.deletedSchedules||{});
    return shape;
  };

  fromSyncShape=function(shape){
    const clean=clone(shape)||{};
    const deleted=clean?._sync?.deletedSchedules||{};
    clean.schedules=clean.schedules&&typeof clean.schedules==="object"?clean.schedules:{};
    for(const weekStart of Object.keys(deleted))delete clean.schedules[weekStart];
    const next=baseFromSyncShape(clean);
    next._sync=clone(clean._sync||{});
    next._sync.deletedSchedules=clone(deleted);
    return next;
  };

  async function syncFromServer(){
    return (await realtimeEngine?.forceSync().catch(()=>false))===true;
  }

  deleteSchedule=async function(){
    if(!requireAdmin()||deletingWeek)return;
    if(!navigator.onLine)return toast("Đang ngoại tuyến · không thể xóa tuần",5000);

    const button=$("#deleteScheduleButton"),oldText=button?.textContent||"Xóa tuần";
    const weekStart=$("#cleanWeek")?.value||currentSchedule()?.weekStart;
    deletingWeek=true;
    if(button){button.disabled=true;button.textContent="Đang kiểm tra…";}

    try{
      const synced=await syncFromServer();
      if(!synced)return toast("Không lấy được dữ liệu mới nhất từ máy chủ",5000);

      const schedule=state.schedules.find(item=>item.weekStart===weekStart);
      if(!schedule)return toast("Không tìm thấy lịch tuần cần xóa",5000);
      const scheduleId=schedule.id;
      if(!confirm(`Xóa lịch ${weekRange(weekStart)}?\n\nCác báo hoàn thành của tuần này cũng sẽ được dọn.`))return;

      if(button)button.textContent="Đang xóa…";
      if(typeof globalThis.deleteScheduleAuthoritatively!=="function")throw new Error("Chức năng xóa máy chủ chưa sẵn sàng. Hãy tải lại ứng dụng.");

      const result=await globalThis.deleteScheduleAuthoritatively({
        firebaseConfig:FIREBASE_CONFIG,
        roomCode:ROOM_CODE,
        deviceId:DEVICE_ID,
        weekStart,
        scheduleId
      });

      if(result?.reason==="changed")throw new Error("Lịch tuần này đã thay đổi trên thiết bị khác. Hãy tải lại rồi thử xóa lại.");

      await realtimeEngine?.deleteTaskSubmissionsForWeek(weekStart,scheduleId).catch(error=>{
        console.warn("P708 cleanup week submissions",error);
      });

      if(!await syncFromServer())return toast("Đã xóa lịch. Hãy đồng bộ trước khi tạo lại.",5000);
      showPage(cleaningRoute(ui.cleaningView,weekStart),{replace:true,scroll:false});
      toast(result?.reason==="already_deleted"?"Tuần này đã được xóa trước đó":"Đã xóa tuần khỏi máy chủ");
    }catch(error){
      console.error("P708 delete schedule",error);
      toast(error?.message||"Không thể xóa tuần",6000);
      await syncFromServer();
    }finally{
      deletingWeek=false;
      if(button){button.disabled=false;button.textContent=oldText;}
    }
  };
})();
