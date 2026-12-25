/**
 * The input of one host operation from its HTTP request. Bytes travel beside
 * the JSON as multipart parts: an imported table is too large to carry as text
 * inside JSON. A part named `arrow` becomes the operation's `arrow` input.
 */
export async function readOperationInput(request: Request): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data"))
    return request.json();
  const form = await request.formData();
  const input: unknown = JSON.parse(String(form.get("input")));
  const arrow = form.get("arrow");
  if (
    input === null ||
    typeof input !== "object" ||
    arrow === null ||
    typeof arrow === "string"
  )
    throw new Error("Invalid multipart input");
  return { ...input, arrow: new Uint8Array(await arrow.arrayBuffer()) };
}
