/** The words in the tips. Kept in one place so that they are easy to review and change. */
export const TIPS = {
  input: 'Where work comes in. Set how much arrives, then draw a line to the step that receives it.',
  step: 'A place where people work on each item. Set how many people there are and how long one item takes.',
  outsideStep: 'Work done by others, such as a vendor. They are never short of people: each item just takes the time you set, nights and weekends included.',
  subProcess: 'A step with a map of its own, for work with a lot going on inside. Double-click it to open it. The main map keeps one box.',
  wayOut: 'Work that reaches this leaves the sub-process by the matching dot on its box.',
  subProcessWork: 'The time our people spend on an average item, counting repeat visits. Work types count by their shared mix.',
  subProcessStartToFinish: 'The work plus the time away with others, such as a customer or a vendor. Waiting for someone here to be free comes on top of this. A run shows it for each step inside.',
  endPoint: 'Where finished work leaves. Every route through the map must reach one.',

  stages: 'Stages divide the map from left to right, such as Intake and Handling. Pull a line out of this bar onto the map, or click the bar. Click a name to change it. Drag a line back here to remove it. Stages never change the results.',
  swimlanes: 'Swimlanes divide the map from top to bottom, for example by channel or by who does the work. Pull a line down from this bar, or click the bar. Click a name to change it. Drag a line back here to remove it. Swimlanes never change the results.',

  name: 'What this box is called on the map and in the results.',
  workArriving: 'The average number of new items per hour or per day. The run varies it at random around this average.',
  per: 'Whether the number is for one hour or one day. An hourly number is the average over all 24 hours, so 10 an hour is 240 a day.',
  arrivalsByHour: 'Off, work arrives at the same rate day and night. On, set how busy each hour is. An hour with 0 gets no new work.',
  arrivalsByWeekday: 'Off, every day gets the same amount. On, set how busy each weekday is. The total for the week stays the same.',

  people: 'How many people work on this step at the same time, during its working hours.',
  workingHours: 'When people are at work. Work that arrives outside these hours waits until the next working day starts.',
  ownHours: 'Give this step different hours from the rest, for example longer days to clear a backlog.',
  handleTime: 'Hands-on time for one person to do one item. Real work varies, so pick the curve that looks most like yours.',
  timeByType: 'Work types can take a different time at this step. One touch is the touch time of the work type, divided by its touches.',
  inGoodOrder: 'Share of finished work that is complete and correct. It leaves by the green dot.',
  notInGoodOrder: 'Share that is incomplete or wrong, such as a missing document. It leaves by the amber dot, often back to an earlier step.',
  escalated: 'Share that needs someone more senior or specialised. It leaves by the red dot.',
  overload:
    'How much waiting work is too much. With 10, the step is flagged once the work waiting reaches 10 times what arrives in a day. A step that gets more work than it can do is flagged either way.',
  newWorkLimit: 'The most new work people can take. Work that comes back to the step is not new and is always taken. Work that arrives after hours counts towards the next working day.',
  whenFull: 'What happens to new work once the limit for the day or week is reached.',
  timeOutside: 'How long an item is away, from being sent until it is done. A day is 24 hours here.',
  shrinkage: 'Of the time you pay for, the part people are not available to work. 10% means about 54 minutes of a 9-hour day.',

  workTypeShare: 'How much of the work is of this type. All types together must total exactly 100%. An input can have a mix of its own: right-click it on the map and choose Properties.',
  ownMix: 'Give this input different shares from the Work types screen. For example, one channel may bring in only new claims while another brings a blend.',
  touches: 'How many times someone works on it from start to finish, on average.',
  touchTime: 'Hands-on time for the whole piece of work, all touches together.',
  target: 'When you want this work to be closed. Results do not compare with it yet, and it never changes a run.',
  closedWithoutPayment: 'Work that ends early, such as a claim that turns out not to be covered. It is the same share of every work type.',
  closedAtStep: 'Work closed without payment is treated like the rest until it gets here. This step closes it, in the time set below.',

  startDate: 'The first day of the run. It decides which weekday each day is, which matters for working hours and for work that differs by weekday. Seasons are not included yet.',

  typical: 'Half of the items take this long or less.',
  slow: '1 item in 10 takes this long or longer. It must be longer than the typical time.',
  typicalSlowUnit: 'Changing this keeps the numbers you typed. A day is one working day of this step, so work that takes 2 days uses 2 full days of one person. If you change the working hours later, times already entered keep their old day length.',
  spread: 'How much the time varies. 0.5 means a typical item is within about half the average either way.',

  busy: 'Share of available time spent working. The closer to 100%, the longer the queues. At 100% nobody is ever free, so extra work just waits.',
  meanWait: 'Average time items waited at this step before someone started them, counting nights and days off. Items still waiting are not counted.',
  newItemWait: 'How long an item arriving at the end of the run would wait here: the backlog, divided by how fast the step works. Rework that comes back, or waiting for the next shift to start, makes it longer.',
  backlogAtEnd: 'Items waiting at this step when the run stopped.',
  openAtEnd: 'Items not finished when the day ended: waiting at a step, held before a full step, or being worked on.',
  heldTime: 'Average time held items waited to be let in. Items still held are not counted, so when the pile grows the real wait is longer.',
  overloaded: 'Yes when, in at least half of the runs, more work arrives than the step can do or its backlog passes the limit set on it. Daily numbers are averages over every day, days off included. Fixing an earlier step can send more work to later ones.',
} as const
