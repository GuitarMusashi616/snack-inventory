// How long food keeps, in days.
//
// 'usda' rows use the short end of USDA FoodKeeper / FSIS ranges, and the after-opening figure for a place when there is one.
// The official file blocks scripted downloads, so they were read on 2026-12-29 from two published copies:
//   https://bitflap.app/otto/tools/food-storage-times/
//   https://thewholefork.com/how-long-does-every-food-last/
// 'estimate' rows have no USDA figure there (some come from university extension services) and are shown as estimates.
// Months count as 30 days and years as 365. A missing place means there is no figure, or USDA advises against it.
import { addDays } from './dates.js';
import { lookupKeys } from './names.js';

export const PLACES = ['fridge', 'freezer', 'pantry'];

const raw = (fridge, freezer, names) => ({ names, place: 'fridge', fridge, freezer, freezeFirst: true });
const fridge = (days, freezer, names, more) => ({ names, place: 'fridge', fridge: days, freezer, ...more });
const pantry = (days, names, more) => ({ names, place: 'pantry', pantry: days, ...more });
const frozen = (days, names) => ({ names, place: 'freezer', freezer: days });
const estimate = { source: 'estimate' };

export const SHELF_LIFE = [
  // Raw meat, poultry and fish
  raw(1, 90, ['ground beef', 'minced beef', 'beef mince', 'hamburger meat', 'ground chuck', 'ground sirloin', 'ground lamb', 'ground veal']),
  raw(1, 90, ['ground pork', 'minced pork', 'pork mince']),
  raw(1, 90, ['ground chicken', 'ground turkey', 'turkey mince', 'chicken mince']),
  raw(1, 90, ['stew meat', 'beef stew meat', 'stewing beef']),
  raw(3, 120, ['steak', 'beef steak', 'sirloin steak', 'ribeye steak', 'ribeye', 'flank steak', 'skirt steak', 'strip steak', 'beef sirloin']),
  raw(3, 120, ['beef roast', 'chuck roast', 'beef chuck roast', 'beef chuck', 'beef brisket', 'pot roast']),
  raw(3, 120, ['pork chop', 'pork loin', 'pork tenderloin', 'pork shoulder', 'pork roast', 'pork butt']),
  raw(3, 120, ['lamb chop', 'lamb leg', 'lamb shoulder']),
  raw(1, 365, ['whole chicken', 'whole turkey']),
  raw(1, 270, ['chicken breast', 'chicken thigh', 'chicken wing', 'chicken drumstick', 'chicken leg', 'chicken tender', 'chicken', 'turkey thigh']),
  raw(1, 30, ['sausage', 'italian sausage', 'pork sausage', 'chicken sausage', 'bratwurst', 'chorizo', 'ground sausage']),
  raw(1, 180, ['cod', 'haddock', 'sole', 'flounder', 'cod fillet', 'haddock fillet', 'white fish']),
  raw(1, 60, ['salmon', 'salmon fillet', 'mackerel', 'tuna steak']),
  raw(1, 180, ['shrimp', 'prawn']),
  raw(1, 180, ['scallop']),

  // Cured and cooked meat
  fridge(7, 30, ['bacon', 'streaky bacon', 'smoked bacon']),
  fridge(7, 30, ['hot dog', 'frankfurter']),
  fridge(3, 30, ['ham', 'cooked ham', 'ham slice']),
  fridge(3, 30, ['lunch meat', 'deli meat', 'deli turkey', 'deli ham', 'deli chicken', 'turkey slice', 'salami']),
  fridge(3, 120, ['rotisserie chicken']),
  fridge(3, 60, ['cooked chicken', 'shredded chicken', 'cooked beef', 'shredded beef', 'cooked pork', 'shredded pork', 'pulled pork']),
  fridge(3, 30, ['cooked fish', 'cooked salmon']),

  // Dairy, eggs and tofu
  fridge(21, 180, ['cheddar', 'cheddar cheese', 'swiss cheese', 'parmesan', 'parmesan cheese', 'hard cheese', 'gruyere']),
  fridge(30, 90, ['shredded cheese', 'shredded cheddar', 'shredded cheddar cheese', 'shredded mozzarella', 'shredded mozzarella cheese', 'shredded mexican cheese', 'mexican cheese blend']),
  fridge(7, 180, ['brie', 'goat cheese', 'soft cheese', 'camembert']),
  fridge(14, undefined, ['cream cheese']),
  fridge(7, undefined, ['cottage cheese']),
  fridge(30, 180, ['butter']),
  fridge(7, 30, ['yogurt', 'greek yogurt', 'plain yogurt', 'yoghurt', 'greek yoghurt']),
  fridge(21, undefined, ['egg']),
  fridge(7, undefined, ['hard boiled egg', 'boiled egg']),
  fridge(7, 150, ['tofu', 'firm tofu', 'silken tofu']),
  fridge(7, undefined, ['soy milk']),
  fridge(7, 90, ['milk', 'whole milk', 'skim milk'], estimate), // USDA only says to follow the package
  fridge(7, undefined, ['sour cream'], estimate),
  fridge(7, 90, ['heavy cream', 'whipping cream', 'heavy whipping cream'], estimate),

  // Fruit
  fridge(3, undefined, ['avocado', 'hass avocado']),
  fridge(28, 240, ['apple'], { pantry: 21 }),
  fridge(3, 60, ['banana']),
  fridge(7, 240, ['blueberry']),
  fridge(3, 365, ['blackberry']),
  fridge(2, 240, ['strawberry', 'raspberry']),
  fridge(10, undefined, ['lemon', 'lime', 'orange', 'mandarin'], { pantry: 10 }),
  fridge(7, 30, ['grape', 'red grape', 'green grape'], { pantry: 1 }),
  fridge(2, 30, ['melon', 'watermelon', 'cantaloupe', 'honeydew']),
  fridge(5, 300, ['pineapple']),
  fridge(3, 60, ['peach', 'nectarine', 'plum', 'pear']),

  // Vegetables
  fridge(3, 150, ['asparagus']),
  fridge(3, 300, ['broccoli', 'broccoli floret']),
  fridge(3, 300, ['cauliflower']),
  fridge(7, 300, ['cabbage', 'red cabbage', 'green cabbage']),
  fridge(14, 300, ['carrot', 'parsnip', 'baby carrot']),
  fridge(7, 300, ['celery', 'celery stalk']),
  fridge(4, undefined, ['cucumber', 'english cucumber']),
  fridge(7, undefined, ['iceberg lettuce', 'romaine', 'romaine lettuce']),
  fridge(3, undefined, ['leaf lettuce', 'lettuce', 'green leaf lettuce', 'red leaf lettuce', 'butter lettuce', 'spinach', 'baby spinach']),
  fridge(3, 300, ['mushroom', 'button mushroom', 'cremini mushroom', 'white mushroom']),
  fridge(4, 180, ['bell pepper', 'red bell pepper', 'green bell pepper', 'yellow bell pepper', 'jalapeno', 'jalapeno pepper']),
  fridge(4, 300, ['zucchini', 'summer squash', 'yellow squash', 'courgette'], { pantry: 1 }),
  pantry(30, ['onion', 'yellow onion', 'white onion', 'red onion', 'sweet onion'], { fridge: 60, freezer: 300 }),
  pantry(30, ['garlic', 'garlic clove', 'garlic bulb', 'garlic head', 'minced garlic'], { fridge: 3, freezer: 30 }),
  pantry(30, ['potato', 'russet potato', 'gold potato', 'yukon gold potato', 'red potato'], { fridge: 7, freezer: 300 }),
  pantry(14, ['sweet potato']),
  pantry(14, ['winter squash', 'butternut squash', 'acorn squash'], { fridge: 30, freezer: 300 }),
  pantry(7, ['tomato', 'roma tomato', 'cherry tomato', 'grape tomato', 'plum tomato', 'beefsteak tomato'], { freezer: 60 }),
  fridge(7, undefined, ['green onion', 'scallion', 'spring onion'], estimate),
  fridge(5, undefined, ['cilantro', 'parsley', 'fresh basil', 'flat leaf parsley'], estimate),
  fridge(14, 150, ['ginger', 'ginger root'], estimate),

  // Bread
  pantry(14, ['bread', 'white bread', 'wheat bread', 'whole wheat bread', 'sandwich bread', 'sourdough', 'sourdough bread', 'bun', 'burger bun',
    'hamburger bun', 'hot dog bun', 'brioche bun', 'roll', 'bread roll'], { fridge: 14, freezer: 90 }),
  pantry(90, ['flour tortilla'], { fridge: 90, freezer: 180 }),
  pantry(7, ['corn tortilla'], { fridge: 30, freezer: 90, ...estimate }),

  // Dry goods
  pantry(365, ['white rice', 'rice', 'long grain rice', 'jasmine rice', 'basmati rice'], { fridge: 180 }),
  pantry(365, ['brown rice'], { fridge: 180 }),
  pantry(365, ['pasta', 'dry pasta', 'dried pasta', 'spaghetti', 'penne', 'macaroni', 'elbow macaroni', 'fettuccine', 'linguine', 'rigatoni', 'fusilli']),
  pantry(180, ['flour', 'white flour', 'all purpose flour'], { fridge: 365 }),
  pantry(540, ['sugar', 'white sugar', 'granulated sugar']),
  pantry(730, ['honey']),
  pantry(60, ['cereal', 'breakfast cereal']),
  pantry(90, ['olive oil', 'vegetable oil', 'canola oil', 'cooking oil'], { fridge: 120 }),
  pantry(60, ['peanut butter']),
  pantry(730, ['ground spice', 'black pepper', 'ground black pepper', 'cumin', 'ground cumin', 'paprika', 'smoked paprika', 'chili powder', 'garlic powder',
    'onion powder', 'ground cinnamon', 'cayenne pepper', 'taco seasoning']),
  pantry(365, ['dried bean', 'dry bean', 'dried black bean', 'dried pinto bean', 'dried lentil']),
  pantry(90, ['baking powder'], estimate),
  pantry(180, ['baking soda'], estimate),
  pantry(365, ['vinegar', 'white vinegar', 'apple cider vinegar', 'rice vinegar'], estimate),
  pantry(1825, ['salt', 'kosher salt', 'sea salt', 'table salt'], estimate),

  // Jars, bottles and cans. The pantry figure is unopened, the fridge figure opened.
  fridge(180, undefined, ['ketchup'], { pantry: 365 }),
  fridge(365, undefined, ['mustard', 'yellow mustard', 'dijon mustard'], { pantry: 365 }),
  fridge(60, undefined, ['mayonnaise', 'mayo'], { pantry: 90 }),
  fridge(30, undefined, ['soy sauce'], { pantry: 1095 }),
  fridge(30, undefined, ['salad dressing', 'ranch dressing', 'ranch', 'caesar dressing'], { pantry: 300 }),
  fridge(180, undefined, ['jam', 'jelly', 'strawberry jam', 'grape jelly'], { pantry: 180 }),
  fridge(30, undefined, ['salsa'], { pantry: 365 }),
  fridge(30, undefined, ['pickle', 'dill pickle', 'pickle chip'], { pantry: 365 }),
  fridge(7, undefined, ['hummus']),
  pantry(540, ['pasta sauce', 'marinara', 'marinara sauce', 'spaghetti sauce'], { fridge: 4 }),
  pantry(730, ['canned bean', 'canned black bean', 'canned kidney bean', 'canned pinto bean', 'canned chickpea', 'canned corn', 'canned vegetable', 'canned soup'], { fridge: 3 }),
  pantry(365, ['canned tomato', 'canned diced tomato', 'canned crushed tomato', 'crushed tomato', 'canned fruit', 'tomato sauce', 'tomato paste'], { fridge: 5 }),
  pantry(730, ['canned tuna', 'canned salmon'], { fridge: 1 }),
  pantry(365, ['chicken broth', 'beef broth', 'vegetable broth', 'chicken stock', 'beef stock', 'vegetable stock'], { fridge: 3, freezer: 60, ...estimate }),

  // Bought frozen
  frozen(300, ['frozen vegetable', 'frozen mixed vegetable', 'frozen pea', 'frozen corn', 'frozen spinach', 'frozen broccoli', 'frozen green bean']),
  frozen(300, ['frozen fruit', 'frozen berry', 'frozen strawberry', 'frozen blueberry', 'frozen mango']),
  frozen(180, ['ice cream', 'vanilla ice cream']),
];

const INDEX = new Map();
for (const entry of SHELF_LIFE) {
  for (const name of entry.names) {
    const [key] = lookupKeys(name);
    if (INDEX.has(key)) throw new Error(`"${name}" is in the shelf-life table twice.`);
    INDEX.set(key, entry);
  }
}

const find = name => lookupKeys(name).map(key => INDEX.get(key)).find(Boolean);

/**
 * How long a food keeps and where it goes by default:
 * { place, keeps: { fridge, freezer, pantry, source } }, or null when the table doesn't have it.
 */
export function shelfLife(name) {
  let entry = find(name);
  let place = entry?.place;
  if (!entry && /\bfrozen\b/i.test(name)) { // "frozen shrimp" is shrimp that arrives frozen
    entry = find(name.replace(/\bfrozen\b/gi, ' '));
    if (!entry?.freezer) return null;
    place = 'freezer';
  }
  if (!entry) return null;
  if (entry.freezeFirst && entry.fridge <= 3) place = 'freezer';
  return {
    place,
    keeps: { fridge: entry.fridge ?? null, freezer: entry.freezer ?? null, pantry: entry.pantry ?? null, source: entry.source ?? 'usda' },
  };
}

/** The same shape, from an estimate supplied by the caller: { place, days, freezerDays? }. */
export function estimatedLife({ place, days, freezerDays }) {
  const keeps = { fridge: null, freezer: freezerDays ?? null, pantry: null, source: 'estimate' };
  keeps[place] = days;
  return { place, keeps };
}

/** { goodUntil, dateSource } for food stored somewhere from `today`, or null when there is no figure. */
export function dateFor(keeps, place, today) {
  if (keeps[place]) return { goodUntil: addDays(today, keeps[place]), dateSource: keeps.source };
  // Food that is fine in the pantry keeps at least as long in the fridge.
  if (place === 'fridge' && keeps.pantry) return { goodUntil: addDays(today, keeps.pantry), dateSource: 'estimate' };
  return null;
}

/** Food moved from the freezer to the fridge: one day to thaw, then its fridge days (one, if unknown). */
export const thawedDate = (keeps, today) => {
  const tomorrow = addDays(today, 1);
  return dateFor(keeps, 'fridge', tomorrow) ?? { goodUntil: addDays(tomorrow, 1), dateSource: 'estimate' };
};
