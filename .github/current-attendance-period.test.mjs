import assert from "node:assert/strict";
import {planCurrentAttendancePeriod} from "./current-attendance-period.mjs";

const members={a:{id:"a",name:"An"},b:{id:"b",name:"Bình"}};
const older={cycleMode:"29-28",cycleStart:"2026-10-31",cycleEnd:"2026-11-28",closed:true};
const payload={members,billingMonths:{"2026-11":older}};
const midnight=new Date("2026-11-28T17:00:00Z");
assert.equal(planCurrentAttendancePeriod(payload,new Date("2026-11-28T16:59:59Z")),null);
const december=planCurrentAttendancePeriod(payload,midnight);
assert.equal(december.month,"2026-12");
assert.equal(december.cycleStart,"2026-11-29");
assert.equal(december.cycleEnd,"2026-12-28");
assert.equal(december.electricity+december.water,0);
assert.deepEqual(Object.keys(december.people),["person:a","person:b"]);
assert.deepEqual(december.people["person:b"].days,{});
assert.equal(planCurrentAttendancePeriod({...payload,billingMonths:{...payload.billingMonths,"2026-12":december}},midnight),null);
assert.deepEqual(payload.billingMonths,{"2026-11":older});

const extended={...payload,billingMonths:{"2026-11":{...older,cycleEnd:"2026-12-01"}}};
assert.equal(planCurrentAttendancePeriod(extended,midnight),null);
assert.equal(planCurrentAttendancePeriod(extended,new Date("2026-12-02T05:00:00Z")).cycleStart,"2026-12-02");
const january=planCurrentAttendancePeriod(payload,new Date("2026-12-28T17:00:00Z"));
assert.equal(january.month,"2027-01");
assert.equal(january.cycleStart,"2026-12-29");
assert.equal(january.cycleEnd,"2027-01-28");
console.log("Attendance period provisioning, timezone, rollover and overlap QA passed.");
