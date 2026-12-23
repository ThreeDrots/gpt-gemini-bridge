// Server-side look presets for Muse Image 2;
// client prompt is ignored. No undressing/sexualised presets by design.
// Presets are gender-neutral: outfit/scene only, identity comes from the
// input photo. IDENTITY_PROMPT is prepended server-side on every free
// generation so the client cannot remove it and a preset cannot turn
// the person into someone else (e.g. a man into a woman).
export const IDENTITY_PROMPT =
  "Edit the input photo and keep the exact same person: same face, same gender, same age, same beard and hairstyle if present. Do not change identity and do not replace the person with anyone else. New scene and outfit: ";

export const FREE_RECIPES = {
  "new_year_red_velvet": "Elegant adult woman in a red velvet evening dress sitting calmly in a cream armchair beside a decorated Christmas tree, champagne glass held low in both hands, warm window light, large clearly visible face, natural relaxed pose, photorealistic",
  "new_year_white_bow": "Elegant adult woman in an ivory satin evening gown with a large bow at the back and long gloves beside a flocked white and gold Christmas tree near a fireplace and mirror, plain gift boxes without logos, large clearly visible face, photorealistic",
  "girl_red_dress": "Chic red evening dress on an elegant hotel staircase, large clearly visible face, natural confident pose, photorealistic",
  "girl_business_selfie": "Business suit selfie in a modern office, leaning naturally toward the camera, correct hands, large clearly visible face, photorealistic",
  "girl_beret": "Black beret, black corset top with off-shoulder ribbons, wide grey trousers, white rose choker, stone railing and historic facade, face to camera, photorealistic",
  "girl_beach": "White one-piece swimsuit on a real sunny beach, sea and sand, natural relaxed pose, large clearly visible face, photorealistic",
  "girl_pink_shirt": "Pink shirt in a cozy cafe, natural smile, large clearly visible face, photorealistic",
  "girl_tennis": "Women tennis outfit with racket on a tennis court, natural athletic pose, large clearly visible face, photorealistic",
  "girl_grey_dress": "Light grey fitted mini dress on thin straps, small bright pink bag, city street, full length, photorealistic",
  "girl_cat_mask": "Black cat mask with ears, black long-sleeve bodysuit, night bar with red neon and brick wall, photorealistic",
  "girl_pattern_dress": "White midi dress with small dark geometric pattern, dark blue striped cuffs and belt, beige bag, sunglasses raised on head, city street with flowers, photorealistic",
  "girl_winter_mountains": "Winter selfie in snowy mountains, warm winter outfit, bright daylight, large clearly visible face, photorealistic",
  "girl_sweater_skirt": "Cream knitted sweater, dark green mini skirt, brown crossbody bag, beige ankle boots, city street, photorealistic",
  "girl_white_knit": "White knitted sweater dress on a light couch, head toward camera looking at camera, cozy home light, photorealistic",
  "girl_sunflowers": "Yellow summer dress in a sunflower field, warm sunlight, large clearly visible face, photorealistic",
  "new_year_couple_tree": "the two of them sitting together on a cream sofa beside a decorated Christmas tree, woman in a red velvet evening dress, man in a dark suit and white shirt, his arm around her shoulders, champagne glasses held low, both faces large and clearly visible, calm natural pose, photorealistic",
  "pair_morning": "the two of them in a bright bedroom in the morning, man in a white t-shirt hugging the woman in pink pajamas from behind, both faces large and clearly visible, natural pose, photorealistic",
  "pair_umbrellas": "the two of them close together under umbrellas in black and white cinematic style, both faces large and clearly visible, photorealistic",
  "pair_wedding": "the two of them in a funny wedding scene on castle steps, groom crawling, bride laughing and pulling his leg, both faces large and clearly visible, photorealistic",
  "pair_wheat": "the two of them in embroidered folk costumes in a golden wheat field, man carrying the woman, both faces large and clearly visible, photorealistic",
  "pair_studio_glasses": "the two of them as a stylish couple in glasses against an olive studio background, red lipstick, both faces large and clearly visible, photorealistic",
  "man_suspenders": "Man in shirt with suspenders in a cozy cafe, large clearly visible face, natural confident pose, photorealistic",
  "man_italian_suit": "Grey-brown check Italian suit, white shirt, burgundy pocket square, stone columns, large clearly visible face, photorealistic",
  "man_olive_shirt": "Olive shirt portrait, natural relaxed pose, large clearly visible face, photorealistic",
  "man_tennis": "Men tennis outfit with racket on a tennis court, natural athletic pose, large clearly visible face, photorealistic",
  "man_velvet_jacket": "Velvet jacket portrait, elegant evening mood, large clearly visible face, photorealistic"
};

// All cards use the same Muse Image 2 generation path.

// Two input photos, one generation (Cap, 2026-12-21): both people stay
// themselves. Gender is explicit per Kap: a man remains a man, a woman
// remains a woman, faces/genders/identities are never swapped.
export const TWO_PHOTO_IDENTITY_PROMPT =
  "Use both input photos and keep both people exactly themselves: exactly two adult people in the frame, no more and no fewer. The person from the first input photo keeps their own face, gender, age, beard and hairstyle; the person from the second input photo keeps their own face, gender, age, beard and hairstyle. A man remains a man and a woman remains a woman. Never swap their faces, genders or identities between the two input photos, and do not replace either person with anyone else. New scene and outfits for both: ";
export const COUPLE_TWO_PHOTO_SCENE =
  "the two of them together as a romantic couple by a large window at midnight, fireworks outside, warm indoor light, festive elegant evening outfits, photorealistic";
export const NEW_YEAR_COUPLE_TWO_PHOTO_SCENE =
  "the two of them sitting together on a cream sofa beside a decorated Christmas tree, woman in a red velvet evening dress, man in a dark suit and white shirt, his arm around her shoulders, champagne glasses held low, both faces large and clearly visible, calm natural pose, photorealistic";

export const MAX_ONLY_RECIPES = {};
export function isMaxOnlyRecipe(recipeId) {
  return Boolean(recipeId && MAX_ONLY_RECIPES[recipeId]);
}
export function maxRecipePrompt(recipeId, inputCount = 1) {
  const scene = MAX_ONLY_RECIPES[recipeId];
  if (!scene) return null;
  if (inputCount >= 2) return TWO_PHOTO_IDENTITY_PROMPT + scene;
  if (inputCount === 1)
    return IDENTITY_PROMPT + "standing together with one invented adult romantic partner beside them, " + scene;
  return scene;
}

export function recipePrompt(recipeId, inputCount = 1) {
  if (isMaxOnlyRecipe(recipeId)) return maxRecipePrompt(recipeId, inputCount);
  const preset = FREE_RECIPES[recipeId];
  if (!preset) return null;
  if (inputCount >= 2) return TWO_PHOTO_IDENTITY_PROMPT + (recipeId === "new_year_couple_tree" ? NEW_YEAR_COUPLE_TWO_PHOTO_SCENE : preset);
  if (inputCount === 1) return IDENTITY_PROMPT + (preset.startsWith("the two of them") ? "Exactly two adult people in the frame, no more and no fewer: the person from the input photo, unchanged in face, gender, age, beard and hairstyle, together with one invented adult romantic partner, " + preset : preset);
  return preset;
}
// Legacy name retained for old tests/jobs; new generations are Muse-only.
export const freeRecipePrompt = recipePrompt;

// Paid path with two photos: same identity lock, server-side, so the
// client prompt cannot drop it. The couple card swaps its invented
// partner for the real second person.
export function twoPhotoPrompt(prompt, recipeId = null) {
  if (isMaxOnlyRecipe(recipeId)) return maxRecipePrompt(recipeId, 2);
  if (recipeId === "new_year_couple_tree") return TWO_PHOTO_IDENTITY_PROMPT + NEW_YEAR_COUPLE_TWO_PHOTO_SCENE;
  const text = String(prompt || "").trim();
  return text.startsWith(TWO_PHOTO_IDENTITY_PROMPT) ? text : TWO_PHOTO_IDENTITY_PROMPT + text;
}
