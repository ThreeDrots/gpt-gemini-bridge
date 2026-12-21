// Server-side free-tier presets. Free FLUX accepts only these recipeIds;
// client prompt is ignored. No undressing/sexualised presets by design.
// Presets are gender-neutral: outfit/scene only, identity comes from the
// input photo. IDENTITY_PROMPT is prepended server-side on every free
// generation so the client cannot remove it and a preset cannot turn
// the person into someone else (e.g. a man into a woman).
export const IDENTITY_PROMPT =
  "Edit the input photo and keep the exact same person: same face, same gender, same age, same beard and hairstyle if present. Do not change identity and do not replace the person with anyone else. New scene and outfit: ";

export const FREE_RECIPES = {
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

// All cards are available on the free path (Cap, 2026-12-21): paid
// levels buy quality and size, not access to a look.

export function freeRecipePrompt(recipeId) {
  const preset = FREE_RECIPES[recipeId];
  return preset ? IDENTITY_PROMPT + preset : null;
}
