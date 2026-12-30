'use strict';
const stages = new Map([
  ['appointment scheduled','appointmentscheduled'],['qualified','qualifiedtobuy'],
  ['qualified to buy','qualifiedtobuy'],['presentation scheduled','presentationscheduled'],
  ['decision maker bought in','decisionmakerboughtin'],['contract sent','contractsent'],
  ['funded','closedwon'],['closed won','closedwon'],['closed lost','closedlost'],
  ['withdrawn','closedlost'],['declined','closedlost'],['not qualified','closedlost']
]);
function stage(status) {
  return stages.get(String(status || '').trim().toLowerCase().replace(/[_ -]+/g,' ')) || null;
}
function advance(record,next) {
  const p=record?.properties;
  const order=[...new Set(stages.values())];
  return p?.pipeline==='default' && order.includes(p.dealstage) &&
    !['closedwon','closedlost'].includes(p.dealstage) && order.indexOf(next)>order.indexOf(p.dealstage);
}
module.exports={stage,advance};
