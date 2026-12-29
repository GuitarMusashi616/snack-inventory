// Starts the app and says what each button on Home opens.
import { onChange, start } from './api.js';
import { drawHome } from './home.js';
import { openMeal } from './meal.js';
import { openPutAway, openWay } from './way.js';

const todo = () => {};
const open = { meal: openMeal, way: openWay, putAway: openPutAway, details: todo, history: todo };

onChange(() => drawHome(open));
start();
