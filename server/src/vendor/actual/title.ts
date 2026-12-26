// Payee names in title case, as Actual Budget writes imported payees ("SHEIN" becomes "Shein"), so
// payees keep the same names after the move off Actual. Copied from Actual Budget's
// loot-core/src/server/accounts/title (via @actual-app/api 26.12.0, dist/index.js), MIT License,
// Copyright James Long. Licence text in NOTICE.md. Changes: TypeScript types, exports.
/* eslint-disable */
const conjunctions = [
	"for",
	"and",
	"nor",
	"but",
	"or",
	"yet",
	"so"
];
const articles = [
	"a",
	"an",
	"the"
];
const prepositions = [
	"aboard",
	"about",
	"above",
	"across",
	"after",
	"against",
	"along",
	"amid",
	"among",
	"anti",
	"around",
	"as",
	"at",
	"before",
	"behind",
	"below",
	"beneath",
	"beside",
	"besides",
	"between",
	"beyond",
	"but",
	"by",
	"concerning",
	"considering",
	"despite",
	"down",
	"during",
	"except",
	"excepting",
	"excluding",
	"following",
	"for",
	"from",
	"in",
	"inside",
	"into",
	"like",
	"minus",
	"near",
	"of",
	"off",
	"on",
	"onto",
	"opposite",
	"over",
	"past",
	"per",
	"plus",
	"regarding",
	"round",
	"save",
	"since",
	"than",
	"through",
	"to",
	"toward",
	"towards",
	"under",
	"underneath",
	"unlike",
	"until",
	"up",
	"upon",
	"versus",
	"via",
	"with",
	"within",
	"without"
];
const lowerCaseSet = new Set([
	...conjunctions,
	...articles,
	...prepositions
]);
const specials = [
	"CLI",
	"API",
	"HTTP",
	"HTTPS",
	"JSX",
	"DNS",
	"URL",
	"CI",
	"CDN",
	"GitHub",
	"CSS",
	"JS",
	"JavaScript",
	"TypeScript",
	"HTML",
	"WordPress",
	"JavaScript",
	"Next.js",
	"Node.js"
];
const character = "[0-9A-Za-zªµºÀ-ÖØ-öø-ˁˆ-ˑˠ-ˤˬˮͰ-ʹͶ-ͷͺ-ͽΆΈ-ΊΌΎ-ΡΣ-ϵϷ-ҁҊ-ԣԱ-Ֆՙա-ևא-תװ-ײء-يٮ-ٯٱ-ۓەۥ-ۦۮ-ۯۺ-ۼۿܐܒ-ܯݍ-ޥޱߊ-ߪߴ-ߵߺऄ-हऽॐक़-ॡॱ-ॲॻ-ॿঅ-ঌএ-ঐও-নপ-রলশ-হঽৎড়-ঢ়য়-ৡৰ-ৱਅ-ਊਏ-ਐਓ-ਨਪ-ਰਲ-ਲ਼ਵ-ਸ਼ਸ-ਹਖ਼-ੜਫ਼ੲ-ੴઅ-ઍએ-ઑઓ-નપ-રલ-ળવ-હઽૐૠ-ૡଅ-ଌଏ-ଐଓ-ନପ-ରଲ-ଳଵ-ହଽଡ଼-ଢ଼ୟ-ୡୱஃஅ-ஊஎ-ஐஒ-கங-சஜஞ-டண-தந-பம-ஹௐఅ-ఌఎ-ఐఒ-నప-ళవ-హఽౘ-ౙౠ-ౡಅ-ಌಎ-ಐಒ-ನಪ-ಳವ-ಹಽೞೠ-ೡഅ-ഌഎ-ഐഒ-നപ-ഹഽൠ-ൡൺ-ൿඅ-ඖක-නඳ-රලව-ෆก-ะา-ำเ-ๆກ-ຂຄງ-ຈຊຍດ-ທນ-ຟມ-ຣລວສ-ຫອ-ະາ-ຳຽເ-ໄໆໜ-ໝༀཀ-ཇཉ-ཬྈ-ྋက-ဪဿၐ-ၕၚ-ၝၡၥ-ၦၮ-ၰၵ-ႁႎႠ-Ⴥა-ჺჼᄀ-ᅙᅟ-ᆢᆨ-ᇹሀ-ቈቊ-ቍቐ-ቖቘቚ-ቝበ-ኈኊ-ኍነ-ኰኲ-ኵኸ-ኾዀዂ-ዅወ-ዖዘ-ጐጒ-ጕጘ-ፚᎀ-ᎏᎠ-Ᏼᐁ-ᙬᙯ-ᙶᚁ-ᚚᚠ-ᛪᛮ-ᛰᜀ-ᜌᜎ-ᜑᜠ-ᜱᝀ-ᝑᝠ-ᝬᝮ-ᝰក-ឳៗៜᠠ-ᡷᢀ-ᢨᢪᤀ-ᤜᥐ-ᥭᥰ-ᥴᦀ-ᦩᧁ-ᧇᨀ-ᨖᬅ-ᬳᭅ-ᭋᮃ-ᮠᮮ-ᮯᰀ-ᰣᱍ-ᱏᱚ-ᱽᴀ-ᶿḀ-ἕἘ-Ἕἠ-ὅὈ-Ὅὐ-ὗὙὛὝὟ-ώᾀ-ᾴᾶ-ᾼιῂ-ῄῆ-ῌῐ-ΐῖ-Ίῠ-Ῥῲ-ῴῶ-ῼⁱⁿₐ-ₔℂℇℊ-ℓℕℙ-ℝℤΩℨK-ℭℯ-ℹℼ-ℿⅅ-ⅉⅎⅠ-ↈⰀ-Ⱞⰰ-ⱞⱠ-Ɐⱱ-ⱽⲀ-ⳤⴀ-ⴥⴰ-ⵥⵯⶀ-ⶖⶠ-ⶦⶨ-ⶮⶰ-ⶶⶸ-ⶾⷀ-ⷆⷈ-ⷎⷐ-ⷖⷘ-ⷞⸯ々-〇〡-〩〱-〵〸-〼ぁ-ゖゝ-ゟァ-ヺー-ヿㄅ-ㄭㄱ-ㆎㆠ-ㆷㇰ-ㇿ㐀䶵一鿃ꀀ-ꒌꔀ-ꘌꘐ-ꘟꘪ-ꘫꙀ-ꙟꙢ-ꙮꙿ-ꚗꜗ-ꜟꜢ-ꞈꞋ-ꞌꟻ-ꠁꠃ-ꠅꠇ-ꠊꠌ-ꠢꡀ-ꡳꢂ-ꢳꤊ-ꤥꤰ-ꥆꨀ-ꨨꩀ-ꩂꩄ-ꩋ가힣豈-鶴侮-頻並-龎ﬀ-ﬆﬓ-ﬗיִײַ-ﬨשׁ-זּטּ-לּמּנּ-סּףּ-פּצּ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼＡ-Ｚａ-ｚｦ-ﾾￂ-ￇￊ-ￏￒ-ￗￚ-ￜ]";
const regex = new RegExp(`(?:(?:(\\s?(?:^|[.\\(\\)!?;:"-])\\s*)(${character}))|(${character}))(${character}*[’']*${character}*)`, "g");
const convertToRegExp = (specials: string[]): Array<[RegExp, string]> => specials.map((s) => [new RegExp(`\\b${s}\\b`, "gi"), s]);
function parseMatch(match: string): string | null {
	const firstCharacter = match[0];
	if (/\s/.test(firstCharacter)) return match.substr(1);
	if (/[()]/.test(firstCharacter)) return null;
	return match;
}
export function title(str: string, options: { special?: string[] } = { special: undefined }): string {
	str = str.toLowerCase().replace(regex, (m: string, lead = "", forced: string, lower: string, rest: string) => {
		const parsedMatch = parseMatch(m);
		if (!parsedMatch) return m;
		if (!forced) {
			const fullLower = lower + rest;
			if (lowerCaseSet.has(fullLower)) return parsedMatch;
		}
		return lead + (lower || forced).toUpperCase() + rest;
	});
	const customSpecials = options.special || [];
	convertToRegExp([...specials, ...customSpecials]).forEach(([pattern, s]) => {
		str = str.replace(pattern, s);
	});
	return str;
}
