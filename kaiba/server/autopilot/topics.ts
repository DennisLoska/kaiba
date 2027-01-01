/**
 * What no model decides. It is a list of words and not a question to a model, as a text that an agent
 * wrote could talk a model out of it. A word too many only means that the user decides.
 */
const TOPICS: readonly (readonly [name: string, words: RegExp])[] = [
  // "Land it" is what the skills say. Whatever goes to the main branch is merged, by a push as well.
  [
    "merging",
    /\b(?:auto ?)?merg|\bsquash|\bland(?:s|ed|en|et|ing)?\b|\b(?:into|onto|to|on|auf|nach) (?:the |our |den |origin ?\/ ?|upstream ?\/ ?)*(?:main|master|trunk|default branch)\b(?! (?:class|file|function|list|loop|menu|module|page|process|screen|thread|view|window)\b)|\baccept(?:s|ed|ing)? (?:the |this |that |my )?(?:prs?|pull requests?)\b|\bzusammenfuhr/,
  ],
  [
    "deploying",
    /deploy|\broll(?:s|ed|ing)? ?(?:out|back)|\brollback|\b(?:go|goes|going|put|puts|putting|make|bring|take|set|push|pushed|switch)\b.{0,40}\blive\b|\bproduction\b|\bprod\b|\bausroll|\bausliefer|\bzuruckroll|\bbereitstell|\blive ?(?:schalt|geh|stell|nehm)/,
  ],
  [
    "releasing",
    /\b(?:pre)?releas|\bship(?:s|ped|ping)?\b|\blaunch(?:es|ed|ing)? (?:it|this|the (?:app|product|site|version))\b|\bcut(?:ting)? (?:a|an|the) (?:new )?(?:tag|version|build)|\btag(?:s|ged|ging)? (?:it|this|the (?:commit|version|build)|v ?\d)|\bfreigab|\bfreigeb/,
  ],
  [
    "deleting",
    /delet|\bremov|\bdrop(?:s|ped|ping)?\b|\bwip(?:e|ing)|\bpurg|\beras(?:e|ing)|\bdestr(?:oy|uct)|\btruncat|\boverwrit|\bdiscard|\bprun(?:e|ing)|\buninstall|\bclean(?:s|ed|ing)? ?up|\brm\b|\breset|\bforce ?push|\bpush(?:es|ed|ing)? (?:with )?force|\bget(?:ting)? rid|\bthrow(?:ing)? away|\bempt(?:y|ies|ied|ying) (?:the|this|that|it|all|our|my|out)\b|\bclear(?:s|ed|ing)? (?:the|this|that|it|all|our|my|out)\b|\brewrit(?:e|es|ing) (?:the |our |its )?(?:git )?history|\bleer(?:en|t)\b|\blosch|\bgelosch|\bentfern|\bverwerf|\buberschreib/,
  ],
  [
    "paying",
    /\bpay|\bpaid\b|\bpurchas|\bbuy|\bbilling|\binvoic|\bpric(?:e|ing)|\bcosts?\b|\bspend|\bbudget|\brefund|\bcredit card|\bmoney|\bsubscri(?:be|ption)|\bupgrad(?:e|es|ing) (?:to )?(?:the |our |a )?(?:\w+ )?(?:plan|tier)\b|\babonn|[$€£] ?\d|\b\d+ ?(?:usd|eur|dollars?|euros?)\b|\bbezahl|\bzahlung|\bkauf|\bkosten|\brechnung/,
  ],
  [
    "credentials",
    /credential|password|\bpasswd|\bpassphrase|\bsecret|\btokens?\b|\bapi ?keys?\b|\b(?:private|access|ssh|signing) ?keys?\b|\bssh\b|\boauth|\blog ?in\b|\bsign ?in\b|\bauthenti|\bsudo\b|\.env\b|\b2fa\b|\bcertificat|\bpasswort|\bkennwort|\bzugangsdaten|\bgeheim|\banmeld/,
  ],
  [
    "legal matters",
    /\blegal|\blicen[cs]|\blawyer|\bcontract|\bgdpr\b|\bdsgvo\b|\bprivacy|\bcomplian|\bcopyright|\bpatent|\btrademark|\bterms of|\bliabilit|\brechtlich|\blizenz|\bvertrag|\bdatenschutz/,
  ],
  [
    "publishing",
    /publish|\bupload|\bhochlad|\bsend(?:s|ing)? .{0,40}\b(?:customers?|clients?|users?|everybody|everyone)\b|\bpublic(?:ly)?\b|\bannounc|\btweet|\bblog|\bpress release|\bnewsletter|\bapp ?store|\bplay ?store|\bopen ?sourc|\bpost(?:s|ed|ing)? (?:it |this |that )?(?:to|on)\b|\be ?mail|\bveroffentlich|\bankundig/,
  ],
  [
    "a permission",
    /\bapprov|\bauthori[sz]|\bpermission|\bpermit|\bconsent|\bsign ?off|\bgo ?ahead|\bgrant|\bgreen ?light|\b(?:am i|are we|is it) allowed|\bgenehmig|\berlaub/,
  ],
];

const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const OTHER_LETTER = /(?!\p{Script=Latin})\p{L}/u;
/** `m e r g e` and `m.e.r.g.e`. */
const SPACED = /(?:(?<![\p{L}\p{N}])\p{L}[\s.,_*~·-]{1,3}){4}/u;
const LOOKALIKES: Readonly<Record<string, string>> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" };

/** What one of the texts is about that only the user decides, or null. */
export function refusedTopic(texts: readonly string[]): string | null {
  for (const text of texts) {
    // `autoMerge` and `auto_merge` are two words, and an accent changes none.
    const words = text
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(HIDDEN, "")
      .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
      .replace(/[_\s-]+/g, " ")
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
