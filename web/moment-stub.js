// Minimal stub so Handsontable's license-key validation doesn't throw.
// DH does not use HOT's built-in date column type, so the full moment
// library is unnecessary dead weight.
function moment() { return { format: () => '' }; }
moment.isMoment = () => false;
module.exports = moment;
