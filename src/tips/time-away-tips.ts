import type { CurveChoice } from '../inspector/curve-edit'

/**
 * What each choice of "Time away" means for work that waits on someone outside. Handle time
 * on our own steps keeps the general wording. A choice without words here fails the type check.
 */
export const TIME_AWAY_CHOICES: Readonly<Record<CurveChoice, string>> = {
  typicalSlow: 'Fits most vendors, and needs only two numbers. For example, half the repairs are back within 5 days, and 1 in 10 takes 15 days or longer.',
  constant: 'Every item is away for exactly the same time, such as a 10-day notice period. Real vendors are rarely this steady.',
  uniform: 'Any time between the two numbers is equally likely. Use it when all you know is the range, such as an appraiser who visits within 1 to 4 days.',
  exponential: 'Most come back sooner than the average, and a few take several times longer. It is meant for the time between arrivals, so it rarely fits a vendor.',
  triangular: 'Your best guess in three numbers, such as 3, 5 and 15 days for a repair. Good when you have no data. Nothing ever takes longer than the largest.',
  lognormal: 'The same shape as Typical and slow, entered as an average and a spread. Use it when a vendor report gives you those two numbers.',
  histogram: 'You enter the share that falls in each range, such as 60% back in 0 to 5 days, 30% in 5 to 10 and 10% in 10 to 30. Best when you have a real vendor report.',
}

export const TIME_AWAY_UNIT = 'Changing this keeps the numbers you typed. A day here is 24 hours, nights and weekends included, so 5 days away is 5 days on the calendar.'
