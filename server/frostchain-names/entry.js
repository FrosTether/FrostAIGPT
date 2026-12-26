import { site } from './worker.js';
import index from './site/index.html';
import style from './site/style.css';

/* global MAKER_JS, COPY_JS, GOOGLE_JS -- filled in by build.mjs */
export default site({ 'index.html': index, 'style.css': style, 'maker.js': MAKER_JS, 'copy.js': COPY_JS, 'google.js': GOOGLE_JS });
