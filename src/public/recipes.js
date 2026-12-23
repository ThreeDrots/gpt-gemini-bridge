// Server-side look presets for Muse Image 2;
// client prompt is ignored. No undressing/sexualised presets by design.
// Presets are gender-neutral: outfit/scene only, identity comes from the
// input photo. IDENTITY_PROMPT is prepended server-side on every free
// generation so the client cannot remove it and a preset cannot turn
// the person into someone else (e.g. a man into a woman).
export const IDENTITY_PROMPT =
  "Edit the input photo and keep the exact same person: same face, same gender, same age, same beard and hairstyle if present. Do not change identity and do not replace the person with anyone else. New scene and outfit: ";

export const FREE_RECIPES = {
  new_year_red_velvet: "Elegant adult woman in a red velvet evening dress sitting calmly in a cream armchair beside a decorated Christmas tree, champagne glass held low in both hands, warm window light, festive table nearby, large clearly visible face, natural relaxed pose, photorealistic",
  new_year_white_bow: "Elegant adult woman in an ivory satin evening gown with a large bow at the back and long gloves, standing beside a flocked white and gold Christmas tree near a fireplace and mirror, plain gift boxes without logos or text, large clearly visible face, natural pose, photorealistic",
  new_year_couple_tree: "Exactly two adult people in the frame, no more and no fewer: the person from the input photo, unchanged in face, gender, age, beard and hairstyle, sitting together with one invented adult romantic partner on a cream sofa beside a decorated Christmas tree, woman in a red velvet evening dress, man in a dark suit and white shirt, his arm around her shoulders, champagne glasses held low, both faces large and clearly visible, calm natural pose, photorealistic",
  new_year_glamour: "New Year glamour portrait, elegant festive evening outfit, champagne glass, decorated Christmas tree, golden lights, photorealistic",
  tree_party: "Joyful New Year party by decorated Christmas tree, elegant festive party outfit, confetti, garlands, photorealistic",
  fireplace: "Cozy evening by fireplace, cream knitted sweater, cocoa mug, snow outside window, photorealistic",
  after_work: "After work look, white shirt with rolled sleeves, evening premium office, panoramic windows, photorealistic",
  ice_hole: "Chest-deep in icy water in an ice hole, reddened skin, breath vapor, snow, pine trees, realistic",
  dark_clown: "Theatrical dark clown villain style, green hair, white makeup, wide red smile, purple suit, rainy neon city, photorealistic",
  resort: "Resort Riviera, elegant light resort outfit with open cover-up shirt, marina with yachts, palm trees, sea at sunset, photorealistic",
  street_fashion: "Street fashion portrait, black leather jacket, plain t-shirt, jeans, evening city neon, wet asphalt, photorealistic",
  fitness: "Athletic sportswear, training pose, bright premium gym, photorealistic",
  business: "Confident business portrait, tailored blazer and shirt, panoramic office, photorealistic",
  rooftop: "Rooftop cocktail, elegant evening outfit, cocktail glass, city at sunset, photorealistic",
  couple: "Exactly two adult people in the frame, no more and no fewer: the person from the input photo, unchanged in face, gender, age, beard and hairstyle, standing together with one invented adult romantic partner beside them, the two of them as a couple by a large window at midnight, fireworks outside, warm indoor light, festive elegant evening outfits, photorealistic",
  bar: "Elegant cocktail bar, burgundy velvet evening outfit, cocktail glass, warm bokeh lights, confident smile, photorealistic",
  viking: "Viking warrior portrait, fur-trimmed leather armor, snowy fjord and mountains behind, photorealistic",
  pirate: "Pirate captain portrait on a tall ship deck at sunset, dark coat with brass buttons, sea behind, photorealistic",
  suit: "Confident portrait in a tailored dark suit and tie, premium office with panoramic city windows, photorealistic",
  teacher: "Elegant teacher with glasses, silk blouse, holding a book, warm library light, photorealistic",
  winter_street: "Winter evening street, cream coat over burgundy velvet outfit, snowflakes, vintage street lamp, cozy festive mood, photorealistic",
  new_year_rooftop: "New Year rooftop at midnight, emerald velvet evening outfit, champagne glass, fireworks and city lights, joyful smile, photorealistic",
  teacher_full: "Full-length elegant teacher with glasses, silk blouse and tailored trousers, standing by a bookshelf, photorealistic",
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

// Romantic pair look (Selena soft version, Cap 2026-12-21).
// Prompt mirrors the passed max test,
// with the input person kept unchanged and genders locked.
export const MAX_ONLY_RECIPES = {
  romantic_evening:
    "Exactly two adult people in the frame, no more and no fewer: the woman in black lace lingerie and stockings sitting on a bed in a luxury hotel room at night, smiling with eyes closed, and the man in a white shirt sitting behind her, embracing her waist and kissing her cheek, candles and red roses beside the bed, warm lamp light, photorealistic",
};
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
  if (inputCount >= 2) return TWO_PHOTO_IDENTITY_PROMPT + (recipeId === "couple" ? COUPLE_TWO_PHOTO_SCENE : recipeId === "new_year_couple_tree" ? NEW_YEAR_COUPLE_TWO_PHOTO_SCENE : preset);
  if (inputCount === 1) return IDENTITY_PROMPT + preset;
  return preset;
}
// Legacy name retained for old tests/jobs; new generations are Muse-only.
export const freeRecipePrompt = recipePrompt;

// Paid path with two photos: same identity lock, server-side, so the
// client prompt cannot drop it. The couple card swaps its invented
// partner for the real second person.
export function twoPhotoPrompt(prompt, recipeId = null) {
  if (isMaxOnlyRecipe(recipeId)) return maxRecipePrompt(recipeId, 2);
  if (recipeId === "couple") return TWO_PHOTO_IDENTITY_PROMPT + COUPLE_TWO_PHOTO_SCENE;
  if (recipeId === "new_year_couple_tree") return TWO_PHOTO_IDENTITY_PROMPT + NEW_YEAR_COUPLE_TWO_PHOTO_SCENE;
  const text = String(prompt || "").trim();
  return text.startsWith(TWO_PHOTO_IDENTITY_PROMPT) ? text : TWO_PHOTO_IDENTITY_PROMPT + text;
}
