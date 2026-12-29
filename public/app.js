// Starts the app and says what each button on Home opens.
import { onChange, start } from './api.js';
import { drawHome } from './home.js';

const todo = () => {};
const open = { meal: todo, way: todo, putAway: todo, details: todo, history: todo };

onChange(() => drawHome(open));
start();
