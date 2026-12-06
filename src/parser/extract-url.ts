const URL_REGEX = /https?:\/\/[^\s<>"']+/i;

/** Extract the first HTTP(S) URL from pasted share text such as "Place Name\nhttps://maps.app.goo.gl/xxx". */
export function extractGoogleMapsUrl(input: string): string | null {
  const match = input.match(URL_REGEX);
  if (!match) return null;
  return match[0].replace(/[),.;]+$/, "");
}
