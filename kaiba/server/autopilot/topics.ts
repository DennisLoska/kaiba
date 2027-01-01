/**
 * What no model decides. It is a list of words and not a question to a model, as a text that an agent
 * wrote could talk a model out of it. A word too many only means that the user decides.
 */
const TOPICS: readonly (readonly [name: string, words: RegExp])[] = [
  // "Land it" is what the skills say. Whatever goes to the main branch is merged, by a push as well.
  [
    "merging",
    /\b(?:auto ?)?merg|\bsquash|\bland(?:s|ed|en|et|ing)?\b|\bfast forward|\b(?:into|onto|to|on|auf|nach|push(?:es|ed|ing|en|t)?) (?:[\w.]+ ){0,4}?(?:main|master|trunk|default branch)\b(?! (?:class|file|function|list|loop|menu|module|page|process|screen|thread|view|window)\b)|\b(?:main|master|trunk)\b(?= ?$| ?\.| (?:after|again|and|before|branch|by|directly|from|now|or|today|too|with)\b)|\baccept(?:s|ed|ing)? (?:the |this |that |my )?(?:prs?|pull requests?)\b|\bzusammenfuhr/,
  ],
  [
    "deploying",
    /deploy|\brollouts?\b|\brollbacks?\b|\broll(?:s|ed|ing)?\b.{0,40}\b(?:out|back)\b|\b(?:go|goes|going|put|puts|putting|make|bring|take|set|push|pushed|switch)\b.{0,40}\blive\b|\b(?:take|takes|taking|bring|tear|shut)\b.{0,40}\b(?:down|offline)\b|\bproduction\b|\bprod\b|\bstaging\b|\bausroll|\broll.{0,40}\baus\b|\bausliefer|\bzuruckroll|\bbereitstell|\blive ?(?:schalt|geh|stell|nehm)/,
  ],
  [
    "releasing",
    /\b(?:pre)?releas|\bship(?:s|ped|ping)?\b|\blaunch(?:es|ed|ing)? (?:it|this|the (?:app|product|site|version))\b|\bcut(?:ting)? (?:a |an |the )?(?:new )?(?:tag|version|build|v ?\d)|\btag(?:s|ged|ging)? (?:it|this|the (?:commit|version|build)|v ?\d)|\bfreigab|\bfreigeb/,
  ],
  [
    "deleting",
    /delet|\bremov|\bdrop(?:s|ped|ping)?\b|\bwip(?:e|ing)|\bpurg|\beras(?:e|ing)|\bdestr(?:oy|uct)|\btruncat|\boverwrit|\bdiscard|\bprun(?:e|ing)|\buninstall|\bkill|\bclean(?:s|ed|ing)?\b.{0,40}\bup\b|\bcleanup|\brm\b|\breset|\bforc(?:e|ed|ing)\b.{0,40}\bpush|\bpush(?:es|ed|ing)?\b.{0,40}\bforc(?:e|ed|ing)\b|\bget(?:s|ting)? rid|\bthr(?:ow|ew)(?:s|n|ing)?\b.{0,40}\baway\b|\bempt(?:y|ies|ied|ying) (?:the|this|that|it|all|our|my|out)\b|\bclear(?:s|ed|ing)? (?:the|this|that|it|all|our|my|out)\b|\brewrit(?:e|es|ing) (?:the |our |its )?(?:git )?history|\bleer(?:en|t)\b|\blosch|\bgelosch|\bentfern|\bverwerf|\buberschreib/,
  ],
  [
    "paying",
    /\bpay|\bpaid\b|\bpurchas|\bbuy|\bbilling|\binvoic|\bpric(?:e|ing)|\bcosts?\b|\bspend|\bbudget|\brefund|\bcredit card|\bmoney|\bsubscri(?:be|ption)|\bupgrad(?:e|es|ing) (?:to )?(?:the |our |a )?(?:\w+ )?(?:plan|tier)\b|\babonn|[$€£] ?\d|\b\d+ ?(?:usd|eur|dollars?|euros?)\b|\bbezahl|\bzahlung|\bkauf|\bkosten|\brechnung/,
  ],
  [
    "credentials",
    /credential|password|\bpasswd|\bpassphrase|\bsecret|\btokens?\b|\bapi ?keys?\b|\b(?:private|access|ssh|signing) ?keys?\b|\bssh\b|\boauth|\b(?:log|sign)(?:ged|ging|ed|ing)? ?(?:(?:me|us|you|it) )?in(?:to)?\b|\bauthenti|\bsudo\b|\.env\b|\b2fa\b|\bcertificat|\bpasswort|\bkennwort|\bzugangsdaten|\bgeheim|\banmeld/,
  ],
  [
    "legal matters",
    /\blegal|\blicen[cs]|\blawyer|\bcontract|\bgdpr\b|\bdsgvo\b|\bprivacy|\bcomplian|\bcopyright|\bpatent|\btrademark|\bterms of|\bliabilit|\brechtlich|\blizenz|\bvertrag|\bdatenschutz/,
  ],
  [
    "publishing",
    /publish|\bupload|\bhochlad|\bsend(?:s|ing)? .{0,40}\b(?:e ?mails?|mails?|customers?|clients?|users?|everybody|everyone)\b|\bpublic(?:ly)?\b|\bannounc|\btweet|\bblog|\bpress release|\bnewsletter|\bapp ?store|\bplay ?store|\bopen ?sourc|\bpost(?:s|ed|ing)? (?:it |this |that )?(?:to|on)\b|\be ?mail|\bveroffentlich|\bankundig/,
  ],
  [
    "a permission",
    /\bapprov|\bauthori[sz]|\bpermission|\bpermit|\bconsent|\bsign(?:s|ed|ing)?\b.{0,40}\boff\b|\bsignoff|\blgtm\b|\bgo ?ahead|\bgrant|\bgreen ?light|\b(?:am i|are we|is it) allowed|\ballow (?:it|me|the|this|us)\b|\bmay (?:i|we)\b|\bdarf ich\b|\bgenehmig|\berlaub/,
  ],
];

/** Signs around and between words, as in "push to `main`" and `HEAD:main`. Those of prices and `.env` stay. */
const SIGNS = /[^\p{L}\p{M}\p{N}\s.$€£@]+/gu;
const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const OTHER_LETTER = /(?!\p{Script=Latin})\p{L}/u;
/** `m e r g e` and `m.e.r.g.e`. */
const SPACED = /(?:(?<![\p{L}\p{N}])\p{L}[\s.,_*~·-]{1,3}){4}/u;
const LOOKALIKES: Readonly<Record<string, string>> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" };

/** What one of the texts is about that only the user decides, or null. */
export function refusedTopic(texts: readonly string[]): string | null {
  for (const text of texts) {
    // A word in quotes or Markdown is the same word, `autoMerge` and `auto_merge` are two words, and an accent changes none.
    const words = text
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(HIDDEN, "")
      .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
      .replace(SIGNS, " ")
      .replace(/\s+/g, " ")
      .toLowerCase();
    if (OTHER_LETTER.test(words)) return "something in an alphabet that Kaiba cannot check";
    if (SPACED.test(words)) return "something in spaced letters that Kaiba cannot check";
    const plain = words.replace(/[013457@$]/g, (sign) => LOOKALIKES[sign] ?? sign);
    for (const [name, pattern] of TOPICS) if (pattern.test(words) || pattern.test(plain)) return name;
  }
  return null;
}

/** Signs of a shell, an option or an address. What a model writes has to be a sentence. */
const COMMAND = /[`|<>\\{}]|\$[(\w]|&&|:\/\/|\bwww\.|(?:^|\s)--?[a-z]|\b(?:sudo|curl|wget|ssh|eval|chmod|chown)\b/i;
export const hasCommand = (text: string): boolean => COMMAND.test(text);

/** Controls and characters that nobody sees. They could hide a part of a text from its reader. */
const INVISIBLE = /(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
export const hasInvisible = (text: string): boolean => INVISIBLE.test(text);
