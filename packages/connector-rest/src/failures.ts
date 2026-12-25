/**
 * What can go wrong with an address a person typed, in words written for them.
 * The host sends only the code; the interface shows the matching message.
 */
export const REST_FAILURES = {
  REST_ADDRESS_PRIVATE:
    "This address is on a private network. DashFrame can only read public addresses.",
  REST_UNREACHABLE: "Couldn't reach this address. Check it and try again.",
  REST_TIMED_OUT: "This address took too long to answer. Try again later.",
  REST_SIGN_IN_REQUIRED:
    "This address needs a sign-in or a key. DashFrame can only read public addresses.",
  REST_ERROR_RESPONSE: "This address answered with an error instead of data.",
  REST_NOT_JSON: "This address didn't return JSON.",
  REST_NO_RECORDS: "No list of records was found at this address.",
  REST_COLUMN_CLASH:
    "Two values in one record would share a column name, so this list can't be loaded.",
  REST_TOO_LARGE:
    "This address returns more data than DashFrame can load. Try one that returns less.",
} as const;

export type RestFailureCode = keyof typeof REST_FAILURES;

/** The message is the code, so it survives every transport as is. */
export function restFailure(code: RestFailureCode, cause?: unknown): Error {
  return new Error(code, { cause });
}

export function isRestFailure(message: string): message is RestFailureCode {
  return Object.hasOwn(REST_FAILURES, message);
}

/** The message for an error the host reported, or nothing if it isn't ours. */
export function restFailureMessage(error: unknown): string | undefined {
  return error instanceof Error && isRestFailure(error.message)
    ? REST_FAILURES[error.message]
    : undefined;
}
