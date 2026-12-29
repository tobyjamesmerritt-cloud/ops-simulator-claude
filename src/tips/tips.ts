/** The words in the tips. Kept in one place so that they are easy to review and change. */
export const TIPS = {
  input: 'Where work comes in. Set how much arrives, then draw a line to the step that receives it.',
  step: 'A place where people work on each item. Set how many people there are and how long one item takes.',
  endPoint: 'Where finished work leaves. Every route through the map must reach one.',

  name: 'What this box is called on the map and in the results.',
  workArriving: 'The average number of new items per hour or per day. The run varies it at random around this average.',
  per: 'Whether the number above is for one hour or one day. A day is 24 hours.',

  people: 'How many people work on this step at the same time. For now they are on duty 24 hours a day; shifts come later.',
  handleTime: 'Hands-on time for one person to do one item. Real work varies, so pick the curve that looks most like yours.',
  inGoodOrder: 'Share of finished work that is complete and correct. It leaves by the green dot.',
  notInGoodOrder: 'Share that is incomplete or wrong, such as a missing document. It leaves by the amber dot, often back to an earlier step.',
  escalated: 'Share that needs someone more senior or specialised. It leaves by the red dot.',
  overload:
    'How much waiting work is too much. With 10, the step is flagged once the work waiting reaches 10 times what arrives in a day. A step that gets more work than it can do is flagged either way.',
  shrinkage: 'Of the time you pay for, the part people are not available to work. 10% means about 54 minutes of a 9-hour day.',

  startDate: 'The first day of the run. It names the days in the results. Every day gets the same average work for now, whatever the weekday or season.',

  spread: 'How much the time varies. 0.5 means a typical item is within about half the average either way.',

  busy: 'Share of available time spent working. The closer to 100%, the longer the queues. At 100% nobody is ever free, so extra work just waits.',
  meanWait: 'Average time items waited at this step before someone started them. Items still waiting are not counted.',
  newItemWait: 'How long an item arriving at the end of the run would wait here: the backlog, divided by how fast the step works. Rework that comes back makes it longer.',
  backlogAtEnd: 'Items waiting at this step when the run stopped.',
  overloaded: 'Yes when, in at least half of the runs, more work arrives than the step can do or its backlog passes the limit set on it. Fixing an earlier step can send more work to later ones.',
} as const
