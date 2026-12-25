// STUB for '@temporalio/activity'. social.abstract.ts builds its error
// classes (RefreshToken, BadBody, Disconnect, PublishedWithError) on top of
// ApplicationFailure; we keep the same constructor shape so `type` and
// `details` survive and the local API can classify errors like Postiz does.
export class ApplicationFailure extends Error {
  public readonly type: string | undefined;
  public readonly nonRetryable: boolean;
  public readonly details: any[];

  constructor(
    message?: string,
    type?: string,
    nonRetryable = false,
    details: any[] = []
  ) {
    super(message || '');
    this.name = 'ApplicationFailure';
    this.type = type;
    this.nonRetryable = nonRetryable;
    this.details = details;
  }
}

// There is never an activity context outside Temporal.
export const Context = {
  current(): never {
    throw new Error('not inside a Temporal activity');
  },
};
