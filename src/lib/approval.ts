/**
 * What a chat message plainly says about an approval. Claude works out which
 * action is meant; this makes sure the words themselves agree before anything is
 * deleted. Any sign of a no beats a yes: being asked again costs nothing.
 */
const NO = /\b(no|nope|not|never|deny|denied|skip|hold|wait|stop|cancel|keep|don'?t|do not)\b/i;
const YES = /\b(yes|yep|yeah|ok|okay|approved?|go( ahead)?|do it|sure)\b/i;

export function plainAnswer(text: string): "approve" | "deny" | null {
  const t = text.replace(/[\u2018\u2019]/g, "'"); // phones type curly apostrophes
  return NO.test(t) ? "deny" : YES.test(t) ? "approve" : null;
}
