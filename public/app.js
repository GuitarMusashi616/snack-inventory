// Starts the app and says what each button on Home opens.
import { onChange, start } from './api.js';
import { openDetails } from './details.js';
import { openHistory } from './history.js';
import { drawHome } from './home.js';
import { openMeal, openRecipe } from './meal.js';
import { openPutAway, openWay } from './way.js';

const open = { meal: openMeal, recipe: openRecipe, way: openWay, putAway: openPutAway, details: openDetails, history: openHistory };

onChange(() => drawHome(open));
start();
