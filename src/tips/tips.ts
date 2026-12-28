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
  missingDocuments:
    'Some finished work cannot go on until the customer sends documents. It waits for them, using none of your people, and someone here chases. When the documents arrive the work comes back here to be done again.',
  missingShare: 'Of all the work finishing this step, the share that is missing documents. The rest is split as set above.',
  replyTime: 'How long the customer takes to reply after a request or a chase, in days.',
  replyChance: 'The chance the customer replies within each wait. If not, someone here chases and the wait starts again.',
  chases: 'How many times someone chases after the first request. After the last one, the work moves on without the documents.',
  chaseTime: 'Hands-on time for one chase, such as a call or an email. It is done by the people on this step.',
  unansweredTo: 'Where work goes when the customer never replies. It moves on without the documents.',
  overload:
    'When to call this step overloaded. With 10, it is flagged once the work waiting reaches 10 times what arrives in a day.',
  shrinkage: 'Of the time you pay for, the part people are not available to work. 10% means about 54 minutes of a 9-hour day.',

  spread: 'How much the time varies. 0.5 means a typical item is within about half the average either way.',

  busy: 'Share of available time spent working. The closer to 100%, the longer the queues.',
  meanWait: 'Average time an item waits at this step before someone starts it.',
  backlogAtEnd: 'Items waiting at this step when the run stopped.',
  overloaded: 'In how many runs the backlog passed the limit set on the step, and from which day.',
} as const
