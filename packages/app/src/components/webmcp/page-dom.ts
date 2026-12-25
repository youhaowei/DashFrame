/** The dashboard items with any part inside the window. */
export function visibleWidgetIds(doc: Document): ReadonlySet<string> {
  const { innerHeight = 0, innerWidth = 0 } = doc.defaultView ?? {};
  const visible = new Set<string>();
  for (const element of doc.querySelectorAll<HTMLElement>(
    "[data-dashframe-widget-id]",
  )) {
    const box = element.getBoundingClientRect();
    if (
      box.bottom > 0 &&
      box.right > 0 &&
      box.top < innerHeight &&
      box.left < innerWidth
    )
      visible.add(element.dataset.dashframeWidgetId!);
  }
  return visible;
}

/**
 * Why an agent must not move the person to another page now: leaving would
 * throw away the note they are writing or the dialog they are filling in.
 */
export function pageBusy(doc: Document): string | null {
  if (doc.querySelector('[role="dialog"], [role="alertdialog"]'))
    return "The person has a dialog open. Ask them to finish or close it, then try again.";
  if (
    doc.activeElement?.closest(
      'textarea, [contenteditable="true"], [contenteditable=""]',
    )
  )
    return "The person is writing on this page. Ask them to finish, then try again.";
  // Text stays unsaved after the focus moves elsewhere.
  if ([...doc.querySelectorAll("textarea")].some(({ value }) => value.trim()))
    return "The person has unsaved text on this page. Ask them to save or clear it, then try again.";
  return null;
}
