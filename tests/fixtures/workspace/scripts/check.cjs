const shared = require('../packages/shared/src/index.ts');
function shadow(require) {
  return require('../packages/core/src/run.ts');
}
module.exports = shared;
