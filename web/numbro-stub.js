// Minimal stub so Handsontable's numeric renderer doesn't throw.
// DH does not use HOT's built-in numeric column type, so the full numbro
// library is unnecessary dead weight.
function numbro() { return { format: () => '' }; }
numbro.languages = () => ({});
numbro.registerLanguage = () => {};
numbro.setLanguage = () => {};
module.exports = numbro;
