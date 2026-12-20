// Server-side free-tier presets. Free FLUX accepts only these recipeIds;
// client prompt is ignored. No undressing/sexualised presets by design.
export const FREE_RECIPES = {
  new_year_glamour: "New Year glamour portrait, golden evening dress with slit, champagne glass, decorated Christmas tree, golden lights, photorealistic",
  tree_party: "Joyful New Year party by decorated Christmas tree, emerald cocktail mini dress, confetti, garlands, photorealistic",
  fireplace: "Cozy evening by fireplace, cream knitted off-shoulder sweater dress, cocoa mug, snow outside window, photorealistic",
  after_work: "After work look, white shirt rolled sleeves, loosened dark tie, evening premium office, panoramic windows, photorealistic",
  ice_hole: "Chest-deep in icy water in an ice hole, reddened skin, breath vapor, snow, pine trees, realistic",
  dark_clown: "Theatrical dark clown villain style, green hair, white makeup, wide red smile, purple suit, rainy neon city, photorealistic",
  resort: "Resort Riviera, elegant black swimsuit, white light cover-up, marina with yachts, palm trees, sea at sunset, photorealistic",
  street_fashion: "Street fashion portrait, black leather jacket, white top, jeans, evening city neon, wet asphalt, photorealistic",
  fitness: "Fitness chic, burgundy sports top and leggings, bright premium gym, photorealistic",
  business: "Confident business portrait, light blazer, silk top, skirt above knee, panoramic office, photorealistic",
  rooftop: "Rooftop cocktail, scarlet satin slip dress with slit, cocktail glass, city at sunset, photorealistic",
  couple: "Couple on sofa with cocoa mugs, knitted sweaters, decorated Christmas tree, golden garlands, photorealistic",
};
export function freeRecipePrompt(recipeId) { return FREE_RECIPES[recipeId] || null; }
