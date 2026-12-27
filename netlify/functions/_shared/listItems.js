// Blank-line filter for ingredient and step lists. An emptied box in the
// admin tool, or a space-only line, would otherwise ship as an empty bullet.
// Used by generate-index.js when pages are built; recipes-app's preview has
// its own copy (recipePageHtml.js), since the two don't share modules.
const isFilled = (item) => typeof item === 'string' && item.trim() !== '';

function filledItems(list) {
  return (Array.isArray(list) ? list : []).filter(isFilled);
}

// Steps keep their original number, because step photos (recipe.stepImages)
// are stored by step number: dropping an empty step must not slide a photo
// onto the step before it.
function filledSteps(list) {
  return (Array.isArray(list) ? list : [])
    .map((text, index) => ({ text, index }))
    .filter((step) => isFilled(step.text));
}

module.exports = { isFilled, filledItems, filledSteps };
