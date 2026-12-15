import { Button, Spinner } from "@wystack/ui-react";
import { ArrowRightIcon, CloudIcon } from "@wystack/ui-react/icons";
import { useId } from "react";
import { DashFrameLogo } from "../DashFrameLogo";
import { AccessShowcase } from "./AccessShowcase";

export type HostedAccessScreenProps =
  | { status: "loading" }
  | { status: "signed-out"; onSignIn: () => void; busy?: boolean }
  | { status: "pending-admission"; onSignOut: () => void; busy?: boolean }
  | { status: "unavailable"; onRetry: () => void; busy?: boolean };

const copy = {
  "signed-out": {
    role: undefined,
    heading: "Sign in to DashFrame",
    description:
      "Access is by invitation only. Sign in with the email address that received your invite.",
  },
  "pending-admission": {
    role: undefined,
    heading: "This account doesn’t have access",
    description: "You’re signed in, but DashFrame access is invite-only.",
  },
  unavailable: {
    role: "alert",
    heading: "Couldn’t check access",
    description: "DashFrame couldn’t confirm your access. Try again.",
  },
  loading: {
    role: "status",
    heading: "Checking access…",
    description: "Checking your session and DashFrame access.",
  },
} as const;

const busyLabel = {
  "signed-out": "Signing in…",
  "pending-admission": "Signing out…",
  unavailable: "Retrying access check…",
};

// Full width and one step taller than the default control, so every state's
// action sits on the same line of the form column.
const actionClassName = "h-10 w-full";

function AccessAction(props: HostedAccessScreenProps) {
  switch (props.status) {
    case "signed-out":
      return (
        <Button
          label="Sign in"
          icon={ArrowRightIcon}
          // The arrow trails the label; the loading spinner takes its place.
          className={`${actionClassName} flex-row-reverse`}
          onClick={props.onSignIn}
          loading={props.busy}
        />
      );
    case "pending-admission":
      return (
        <Button
          className={actionClassName}
          label="Sign out"
          variant="outline"
          onClick={props.onSignOut}
          loading={props.busy}
        />
      );
    case "unavailable":
      return (
        <Button
          className={actionClassName}
          label="Try again"
          onClick={props.onRetry}
          loading={props.busy}
        />
      );
    case "loading":
      return (
        <div className="flex h-10 items-center text-neutral-fg-subtle">
          <Spinner
            size="sm"
            aria-hidden
            className="motion-reduce:animate-none"
          />
        </div>
      );
  }
}

/** Displays a host-resolved access state. The caller owns verification and actions. */
export function HostedAccessScreen(props: HostedAccessScreenProps) {
  const headingId = useId();
  const { heading, description, role } = copy[props.status];

  return (
    <main className="flex min-h-svh items-center justify-center bg-surface-base px-4 py-8 text-neutral-fg">
      <section
        aria-labelledby={headingId}
        className="grid w-full max-w-md gap-2 rounded-[var(--surface-radius)] bg-neutral-bg/90 p-2 saturate-[1.2] shadow-[var(--surface-shadow)] md:max-w-[52.375rem] md:grid-cols-[minmax(0,23fr)_minmax(0,28.375fr)] md:grid-rows-[25.4375rem] md:gap-0"
      >
        <div className="flex flex-col justify-center px-5 pt-7 pb-6 md:px-7 md:py-9 lg:px-9">
          <div className="mb-7 grid size-12 place-items-center rounded-[11px] bg-neutral-bg shadow-[var(--surface-shadow)] md:mb-7.5 dark:ring-1 dark:ring-neutral-fg/5">
            <DashFrameLogo className="size-8" />
          </div>
          <div role={role} aria-atomic={role ? true : undefined}>
            <h1
              id={headingId}
              className="text-[27px] leading-[1.2] font-semibold tracking-[-0.037em]"
            >
              {heading}
            </h1>
            <p className="mt-3 max-w-[17.375rem] text-sm leading-[1.55] text-pretty text-neutral-fg-subtle">
              {description}
            </p>
          </div>
          <div className="mt-6">
            <AccessAction {...props} />
            {props.status !== "loading" && (
              <p role="status" className="sr-only">
                {props.busy ? busyLabel[props.status] : ""}
              </p>
            )}
          </div>
          {props.status === "signed-out" && (
            <p className="mt-5 flex items-center gap-[7px] text-xs leading-normal text-neutral-fg-subtle">
              <CloudIcon aria-hidden className="size-4 shrink-0" />
              Your data is saved to your account.
            </p>
          )}
        </div>
        <AccessShowcase />
      </section>
    </main>
  );
}
