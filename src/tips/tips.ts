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
    'When to call this step overloaded. With 10, it is flagged once the work waiting reaches 10 times what arrives in a day.',
  shrinkage: 'Of the time you pay for, the part people are not available to work. 10% means about 54 minutes of a 9-hour day.',

  startDate: 'The first day of the run. It names the days in the results. Every day gets the same average work for now, whatever the weekday or season.',

  spread: 'How much the time varies. 0.5 means a typical item is within about half the average either way.',

  busy: 'Share of available time spent working. The closer to 100%, the longer the queues.',
  meanWait: 'Average time an item waits at this step before someone starts it.',
  backlogAtEnd: 'Items waiting at this step when the run stopped.',
  overloaded: 'In how many runs the backlog passed the limit set on the step, and from which day.',
} as const
