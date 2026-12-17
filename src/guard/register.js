// Load before anything else:  node --import ./src/guard/register.js <script>
// Worker threads get this file in their execArgv automatically (patches/worker_threads.js).
import { installGuard } from './install.js';

installGuard();
