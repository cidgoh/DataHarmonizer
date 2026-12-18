// jquery-ui-bundle is a plain script that expects a global jQuery (webpack
// used to supply it through AMD). Import this module before jquery-ui-bundle.
import $ from 'jquery';

if (typeof window !== 'undefined') {
  window.jQuery = window.jQuery || $;
  window.$ = window.$ || $;
}

export default $;
