import type { JobStage } from './types'

/**
 * Where approved extra work lands (migration 0074).
 *
 * The owner, 2026-11-30: "if extra / recommended work gets approved after the
 * job is closed, it needs to get added onto a new job. If the work gets
 * approved while the job is still open, it can just get added onto the open
 * job."
 *
 * "Closed" is the job's stage: done. Scheduled and in progress are open. A
 * job is one bill here, so work added under a finished job's invoice lands on
 * no paper at all (J021: the charge more than doubled under a paid invoice).
 * The database holds the same line (apply_quote_to_job refuses a done job;
 * convert_quote_to_job makes the new one), so this file only decides what the
 * screens say and which of the two they call.
 */

/** The job an add-on quote was written against, as far as this rule cares. */
export interface AddOnTarget {
  id: string
  job_number: string
  stage: JobStage
}

export function jobIsClosed(job: Pick<AddOnTarget, 'stage'> | null | undefined): boolean {
  return job?.stage === 'done'
}

/**
 * An add-on quote that will start a NEW job instead of landing on its own:
 * not applied yet, its job finished, and not declined (a declined quote adds
 * no work anywhere; it only files its lines as follow-ups on the job, which
 * is still right on a finished one).
 */
export function startsNewJob(
  quote: { job_id: string | null; applied_at: string | null; status: string },
  job: Pick<AddOnTarget, 'stage'> | null | undefined,
): boolean {
  return !!quote.job_id && !quote.applied_at && quote.status !== 'declined' && jobIsClosed(job)
}

/** apply_quote_to_job's refusal for a finished job (0074). */
export function isJobClosedError(e: unknown): boolean {
  const message = (e as { message?: string } | null)?.message ?? (typeof e === 'string' ? e : '')
  return message.includes('job_closed')
}

export const EXTRA_WORK = {
  /** The quote form, written from a finished job's "Quote extra work". */
  formClosed: (jobNumber: string) =>
    `${jobNumber} is finished, so when the customer approves, this work starts a new job of its own. ${jobNumber} and its invoice stay as they are.`,
  /** The convert panel on the quote, for an add-on whose job is finished. */
  panelClosed: (jobNumber: string) =>
    `${jobNumber} is finished, so this work starts a new job with its own date, mileage and invoice. ${jobNumber} and its invoice stay exactly as they are.`,
  /** How to put it on the old job after all, when that is what happened. */
  panelReopen: (jobNumber: string) =>
    `Was this work part of ${jobNumber}'s visit? Move ${jobNumber} back to In progress on its page first, then apply it there. A job with a payment on it stays done.`,
  /** The line under the buttons, so the button's new name is explained. */
  hintClosed: (jobNumber: string) => `${jobNumber} is finished. This work will start a new job.`,
  /** Apply was refused because the job was finished in the meantime. */
  closedMeanwhile: (jobNumber: string) =>
    `${jobNumber} has been marked done, so nothing was added to it. This work starts a new job instead.`,
  /** The database handed back the finished job: migration 0074 is not applied. */
  needsUpdate: (jobNumber: string) =>
    `Nothing was created. Starting a new job from extra work on a finished job needs a database update (0074) that isn't applied yet. ${jobNumber} was not changed.`,
  /** The customer declined on their phone between the tap and the save. */
  declinedMeanwhile: 'The customer declined this quote in the meantime, so no job was created.',
  /** The job was reopened between the tap and the save. */
  reopenedMeanwhile: (jobNumber: string) =>
    `${jobNumber} is open again, so nothing was created. Use Apply to job to add this work to it.`,
} as const
