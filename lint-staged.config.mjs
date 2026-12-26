/**
 * AI News Studio — configuration lint-staged.
 *
 * Approuvé le 2026-12-26 : lint-staged@17.7.1 (MIT, Node >= 22.22.1).
 * Sous forme de chaînes : lint-staged ajoute automatiquement la liste des
 * fichiers stagés à chaque commande — c'est ce qui limite oxlint et le
 * contrôle de fins de ligne aux fichiers stagés uniquement.
 *
 * @type {import('lint-staged').Configuration}
 */
export default {
  '*.{ts,tsx,js,mjs}': 'npx oxlint',
  '*': 'node scripts/check-staged-line-endings.mjs',
};
