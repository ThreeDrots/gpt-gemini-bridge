// Server-side look presets. Prompts stay on the server: the mini-app
// receives only id/title/description/tab/image for each look.
export const IDENTITY_PROMPT =
  "Edit the input photo and keep the exact same person: same face, same gender, same age, same beard and hairstyle if present. Do not change identity and do not replace the person with anyone else. New scene and outfit: ";

export const LIVE_SUFFIX =
  " Make it feel alive and candid, like a real caught moment: natural relaxed pose and genuine emotion, a slightly imperfect strand of hair or fold of clothing, living light with soft real shadows, believable details of the surroundings. Not a glossy doll, not a studio mannequin, not plastic skin.";

export const TWO_PHOTO_IDENTITY_PROMPT =
  "Use both input photos and keep both people exactly themselves: exactly two adult people in the frame, no more and no fewer. The person from the first input photo keeps their own face, gender, age, beard and hairstyle; the person from the second input photo keeps their own face, gender, age, beard and hairstyle. A man remains a man and a woman remains a woman. Never swap their faces, genders or identities between the two input photos, and do not replace either person with anyone else. New scene and outfits for both: ";

// Order is the showcase order inside each tab. The first four of every
// tab are shown on the home screen, the rest continue below the fold.
export const LOOKS = [
  // Девушки. Seasonal New Year looks first; after the season move them
  // down this list into the catalog order.
  { id: "woman_new_year_red_velvet", tab: "women", season: "new_year", title: "Красный бархат у ёлки", desc: "Спокойная поза сидя, красное бархатное платье и бокал шампанского.", img: "/public/img/woman-new-year-red-velvet.jpg?v=2", prompt: "calm seated New Year portrait in a cream boucle armchair, deep red velvet long dress with a soft cowl neckline and long sleeves, holding a champagne flute with both hands, decorated Christmas tree with red and gold ornaments and gift boxes beside her, candlelight and a snowy evening city outside the window, elegant festive mood, photorealistic, no readable text" },
  { id: "woman_new_year_white_bow", tab: "women", season: "new_year", title: "Белое платье с бантом", desc: "Белое атласное платье, большой бант и белая ёлка у камина.", img: "/public/img/woman-new-year-white-bow.jpg", prompt: "three-quarter back view New Year portrait in an ivory satin evening gown with an open back and a very large bow at the waist, long white gloves, gently holding a white Christmas ornament by a frosted white-and-gold Christmas tree, marble fireplace with candles, gilded mirror and wrapped gifts behind, bright elegant festive light, photorealistic, no readable text" },
  { id: "woman_red_dress", tab: "women", title: "Красное платье", desc: "Вечернее красное платье у мраморной лестницы, тёплый свет отеля.", img: "/public/img/woman-red-dress.jpg", prompt: "full-length elegant portrait in a long red evening gown with a draped neckline and a high slit, standing by an ornate marble staircase with a brass railing in a luxury hotel lobby, warm chandelier light, confident relaxed pose, photorealistic, no text" },
  { id: "woman_business_selfie", tab: "women", title: "Деловое селфи", desc: "Чёрный жакет и панорамный офис с видом на город.", img: "/public/img/woman-business-selfie.jpg?v=2", prompt: "bright business selfie in a black blazer over a white top, modern panoramic office with a city skyline behind, soft daylight, confident smile, photorealistic, no text" },
  { id: "woman_beret", tab: "women", title: "Берет", desc: "Парижская улица, чёрный берет и корсетный топ.", img: "/public/img/woman-beret.jpg", prompt: "Parisian street portrait in a black beret, black corset-style top and light grey wide trousers, leaning on a stone balustrade with classic facades and flowers behind, soft daylight, photorealistic, no text" },
  { id: "woman_beach", tab: "women", title: "Пляж", desc: "Солнечный пляж, море и лёгкий летний образ.", img: "/public/img/woman-beach.jpg", prompt: "sunny beach portrait in a simple white one-piece swimsuit, sitting on warm sand with turquoise sea and a green headland behind, natural summer light, relaxed smile, photorealistic, no text" },
  { id: "woman_pink_cafe", tab: "women", title: "Кафе в розовом", desc: "Розовая рубашка, кофе и уличное кафе в старом городе.", img: "/public/img/woman-pink-cafe.jpg", prompt: "relaxed portrait at a street cafe table with a cup of coffee, oversized pink shirt over a white top and light jeans, sunglasses, historic European street behind, sunny daylight, photorealistic, no readable text" },
  { id: "woman_winter_mountains", tab: "women", title: "Зима в горах", desc: "Снежные горы, тёплый шарф и зимняя куртка.", img: "/public/img/woman-winter-mountains.jpg", prompt: "winter selfie in a beige puffer jacket and a thick cream knitted scarf, snow-covered alpine peaks and pine trees behind, bright blue sky, photorealistic, no text" },
  { id: "woman_cat", tab: "women", title: "Кошка", desc: "Чёрный образ с маской кошки и красный неон.", img: "/public/img/woman-cat.jpg", prompt: "playful night portrait in a black cat-ear mask and a black zip-up outfit, red neon light and dark brick wall behind, cinematic glow, photorealistic, no readable text" },
  { id: "woman_pattern_dress", tab: "women", title: "Платье в горошек", desc: "Лёгкое белое платье и улица с цветами.", img: "/public/img/woman-pattern-dress.jpg", prompt: "full-length portrait in a white polka-dot midi dress with a dark belt and white sneakers, small crossbody bag, flower-filled old-town street behind, soft daylight, photorealistic, no text" },
  { id: "woman_sweater_skirt", tab: "women", title: "Свитер и юбка", desc: "Белый свитер, зелёная юбка и брусчатка старого города.", img: "/public/img/woman-sweater-skirt.jpg", prompt: "full-length street portrait in a cream oversized sweater, dark green mini skirt and beige ankle boots, cobblestone old-town street with cafe terraces behind, soft daylight, photorealistic, no text" },
  { id: "woman_white_knit", tab: "women", title: "Белый вязаный", desc: "Уютный белый свитер и мягкий диван дома.", img: "/public/img/woman-white-knit.jpg", prompt: "cozy home portrait in an oversized white cable-knit sweater, lying back on a soft cream sofa with a cup of coffee nearby, warm window light, relaxed mood, photorealistic, no text" },
  { id: "woman_sunflowers", tab: "women", title: "Подсолнухи", desc: "Жёлтый образ в поле подсолнухов под синим небом.", img: "/public/img/woman-sunflowers.jpg", prompt: "bright summer selfie in a yellow sundress holding a straw hat, sunflower field and clear blue sky behind, golden sunlight, photorealistic, no text" },
  { id: "woman_grey_dress", tab: "women", title: "Серое платье", desc: "Городское селфи в сером платье у каменной стены.", img: "/public/img/woman-grey-dress.jpg", prompt: "city selfie in a fitted light grey dress with a small pink bag over the shoulder, old stone wall and quiet street behind, soft overcast daylight, photorealistic, no text" },
  { id: "woman_tennis", tab: "women", title: "Теннис", desc: "Теннисный корт, ракетка и зелёный свитер на плечах.", img: "/public/img/woman-tennis.jpg", prompt: "full-length tennis portrait in a black polo shirt and white pleated tennis skirt, green sweater over the shoulders, holding a tennis racket on a sunny court with palm trees behind, photorealistic, no text" },

  // Пары. Seasonal New Year pair first.
  { id: "pair_new_year_tree", tab: "pairs", pair: true, season: "new_year", title: "Пара у ёлки", desc: "Тёплые объятия у ёлки, лоб ко лбу и домашний свет.", img: "/public/img/pair-new-year-tree.jpg", prompt: "the two of them sitting on the floor at home embracing forehead to forehead with eyes closed and smiling, one in a black beret, black cardigan and dark trousers, the other in a light blue shirt and grey trousers, a decorated Christmas tree with warm bokeh lights and ornaments in the left foreground, cozy evening living room behind, tender romantic mood, photorealistic, no readable text" },
  { id: "pair_morning", tab: "pairs", pair: true, title: "Утренняя пара", desc: "Тёплое утро вдвоём, светлая спальня и улыбки.", img: "/public/img/pair-morning.jpg", prompt: "the two of them cuddling and laughing in a bright bedroom in the morning, soft pink and white sleepwear, white bedding, plants and warm window light, cozy romantic mood, photorealistic, no text" },
  { id: "pair_umbrellas", tab: "pairs", pair: true, title: "Под зонтом", desc: "Чёрно-белая пара под зонтом на вечернем вокзале.", img: "/public/img/pair-umbrellas.jpg", prompt: "black-and-white romantic portrait of the two of them close together under a large umbrella at a rainy evening train station, elegant coats, wet platform and a train behind, cinematic light, photorealistic, no readable text" },
  { id: "pair_wedding", tab: "pairs", pair: true, title: "Весёлая свадьба", desc: "Свадебный смех на каменной лестнице старого города.", img: "/public/img/pair-wedding.jpg", prompt: "joyful wedding photo of the two of them laughing on old stone steps, one in a white wedding dress holding a bouquet and the other in a white shirt, black trousers and a white cap playfully leaning on the steps, old town and green hills behind, sunny daylight, photorealistic, no text" },
  { id: "pair_wheat", tab: "pairs", pair: true, title: "Пшеница", desc: "Пара в вышиванках посреди золотого пшеничного поля.", img: "/public/img/pair-wheat.jpg", prompt: "the two of them laughing together in a golden wheat field, wearing white embroidered folk shirts with red patterns, a wildflower wreath, green trees and summer sky behind, warm sunlight, photorealistic, no text" },
  { id: "pair_studio_glasses", tab: "pairs", pair: true, title: "Студия и очки", desc: "Студийный портрет пары в очках на оливковом фоне.", img: "/public/img/pair-studio-glasses.jpg", prompt: "warm studio portrait of the two of them close together wearing glasses, beige shirt and denim jacket, plain olive-green background, soft studio light, photorealistic, no text" },

  // Мужчины
  { id: "man_suspenders", tab: "men", title: "Подтяжки", desc: "Белая рубашка, подтяжки и кофе на площади старого города.", img: "/public/img/man-suspenders.jpg", prompt: "portrait at a cafe table with a cup of coffee, white shirt with black suspenders and dark sunglasses, historic European square with a cathedral behind, sunny daylight, photorealistic, no readable text" },
  { id: "man_italian_suit", tab: "men", title: "Итальянский костюм", desc: "Серый костюм-тройка у классической колоннады.", img: "/public/img/man-italian-suit.jpg", prompt: "full-length portrait in a grey plaid three-piece Italian suit with a white shirt and burgundy pocket square, classical stone colonnade behind, soft daylight, photorealistic, no text" },
  { id: "man_olive_shirt", tab: "men", title: "Оливковая рубашка", desc: "Оливковая рубашка и солнечная городская улица.", img: "/public/img/man-olive-shirt.jpg", prompt: "street portrait in an olive-green button-up shirt with rolled sleeves and dark sunglasses, elegant city street with trees and classic facades behind, sunny daylight, photorealistic, no text" },
  { id: "man_tennis", tab: "men", title: "Теннис", desc: "Теннисный корт, ракетка и зелёный свитер на плечах.", img: "/public/img/man-tennis.jpg?v=2", prompt: "tennis portrait in a dark polo shirt and white shorts, green sweater over the shoulders, holding a tennis racket on a sunny court with palm trees behind, photorealistic, no text" },
  { id: "man_velvet_blazer", tab: "men", title: "Бархатный пиджак", desc: "Зелёный бархатный пиджак и уличное кафе.", img: "/public/img/man-velvet-blazer.jpg", prompt: "portrait at a street cafe in a dark green velvet blazer over a patterned shirt, dark sunglasses, historic European street behind, sunny daylight, photorealistic, no readable text" },
];

export const LOOK_TABS = ["women", "pairs", "men"];
const LOOK_BY_ID = new Map(LOOKS.map((look) => [look.id, look]));

// Legacy recipe ids stay resolvable server-side so old jobs/history do
// not break; they are not shown in the showcase anymore.
const LEGACY_RECIPES = {
  new_year_glamour: "New Year glamour portrait, elegant festive evening outfit, champagne glass, decorated Christmas tree, golden lights, photorealistic, no text",
  tree_party: "Joyful New Year party by decorated Christmas tree, elegant festive party outfit, confetti, garlands, photorealistic, no text",
  fireplace: "Cozy evening by fireplace, cream knitted sweater, cocoa mug, snow outside window, photorealistic, no text",
  after_work: "After work look, white shirt with rolled sleeves, evening premium office, panoramic windows, photorealistic, no text",
  ice_hole: "Chest-deep in icy water in an ice hole, reddened skin, breath vapor, snow, pine trees, realistic, no text",
  dark_clown: "Theatrical dark clown villain style, green hair, white makeup, wide red smile, purple suit, rainy neon city, photorealistic, no text",
  resort: "Resort Riviera, elegant light resort outfit, marina with yachts, palm trees, sea at sunset, photorealistic, no text",
  street_fashion: "Street fashion portrait, black leather jacket, plain t-shirt, jeans, evening city neon, wet asphalt, photorealistic, no text",
  fitness: "Athletic sportswear, training pose, bright premium gym, photorealistic, no text",
  business: "Confident business portrait, tailored blazer and shirt, panoramic office, photorealistic, no text",
  rooftop: "Rooftop cocktail, elegant evening outfit, cocktail glass, city at sunset, photorealistic, no text",
  viking: "Viking warrior portrait, fur-trimmed leather armor, snowy fjord and mountains behind, photorealistic, no text",
  pirate: "Pirate captain portrait on a tall ship deck at sunset, dark coat with brass buttons, sea behind, photorealistic, no text",
  suit: "Confident portrait in a tailored dark suit and tie, premium office with panoramic city windows, photorealistic, no text",
  teacher: "Elegant teacher with glasses, silk blouse, holding a book, warm library light, photorealistic, no text",
  winter_street: "Winter evening street, cream coat, snowflakes, vintage street lamp, cozy festive mood, photorealistic, no text",
  new_year_rooftop: "New Year rooftop at midnight, emerald velvet evening outfit, champagne glass, fireworks and city lights, joyful smile, photorealistic, no text",
  teacher_full: "Full-length elegant teacher with glasses, silk blouse and tailored trousers, standing by a bookshelf, photorealistic, no text",
};
const LEGACY_PAIR_RECIPES = {
  couple: "the two of them together as a romantic couple by a large window at midnight, fireworks outside, warm indoor light, festive elegant evening outfits, photorealistic, no text",
  romantic_evening: "the two of them in a luxury hotel room at night with candles and red roses, elegant evening outfits, warm lamp light, photorealistic, no text",
};

export function isKnownRecipe(recipeId) {
  return Boolean(recipeId && (LOOK_BY_ID.has(recipeId) || LEGACY_RECIPES[recipeId] || LEGACY_PAIR_RECIPES[recipeId]));
}
export function isPairRecipe(recipeId) {
  return Boolean(recipeId && (LOOK_BY_ID.get(recipeId)?.pair || LEGACY_PAIR_RECIPES[recipeId]));
}
export function isMaxOnlyRecipe() {
  return false;
}

export function recipePrompt(recipeId, inputCount = 1) {
  const look = LOOK_BY_ID.get(recipeId);
  if (look?.pair) return inputCount === 2 ? TWO_PHOTO_IDENTITY_PROMPT + look.prompt + LIVE_SUFFIX : null;
  if (look) return inputCount === 1 ? IDENTITY_PROMPT + look.prompt + LIVE_SUFFIX : null;
  if (LEGACY_PAIR_RECIPES[recipeId]) return inputCount === 2 ? TWO_PHOTO_IDENTITY_PROMPT + LEGACY_PAIR_RECIPES[recipeId] + LIVE_SUFFIX : null;
  const preset = LEGACY_RECIPES[recipeId];
  if (!preset) return null;
  return inputCount === 1 ? IDENTITY_PROMPT + preset + LIVE_SUFFIX : null;
}
export const freeRecipePrompt = recipePrompt;

export function twoPhotoPrompt(prompt, recipeId = null) {
  const preset = recipePrompt(recipeId, 2);
  if (preset) return preset;
  const text = String(prompt || "").trim();
  return (text.startsWith(TWO_PHOTO_IDENTITY_PROMPT) ? text : TWO_PHOTO_IDENTITY_PROMPT + text) + LIVE_SUFFIX;
}

export function customPrompt(prompt, inputCount = 0) {
  const text = String(prompt || "").trim();
  if (!text) return text;
  const base = inputCount === 1 && !text.startsWith(IDENTITY_PROMPT) ? IDENTITY_PROMPT + text : text;
  return base + LIVE_SUFFIX;
}
