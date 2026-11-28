const path = require('path');
const { NormalModuleReplacementPlugin } = require('webpack');

const HtmlWebpackPlugin = require('html-webpack-plugin');
const CopyPlugin = require('copy-webpack-plugin');

module.exports = (env, argv) => {
  const isDev = argv.mode === 'development';

  var config = {
    context: path.resolve(__dirname),
    entry: './index.js',
    resolve: {
      alias: {
        '@': path.dirname(path.resolve(__dirname)), // this sets '@/' as an alias for the projectroot
      },
    },
    output: {
      path: path.resolve(__dirname, 'dist'),
      filename: 'scripts/[name].js',
    },
    externals: {
      // Without declaring `schemas` as external, Webpack will attempt to look
      // for the `schemas` library and bundle it. However, we want our schemas
      // bundle to be separate from this one. This external config tells webpack
      // that the schemas library will instead be supplied at runtime. External
      // libraries can be provided in multiple ways, but we provide it through a
      // script reference in the HTML file outputted by this bundle.
      // https://webpack.js.org/configuration/externals/#externals
      schemas: 'schemas',
    },
    plugins: [
      // ── Bundle-size optimisations ───────────────────────────────────────────
      //
      // xlsx ships a 472 K codepage table (cpexcel.js) for reading legacy
      // non-UTF-8 .xls files (Windows-1252, Shift-JIS, …).  DH only writes
      // xlsx and reads UTF-8 exports, so the table is dead weight.
      // NormalModuleReplacementPlugin is used instead of IgnorePlugin because
      // xlsx.js requires cpexcel unconditionally at module-init time; IgnorePlugin
      // makes webpack emit a "module not found" error that throws immediately.
      // The stub returns an empty object so the require succeeds silently.
      new NormalModuleReplacementPlugin(
        /[\\/]dist[\\/]cpexcel\.js$/,
        path.resolve(__dirname, 'cpexcel-stub.js')
      ),
      //
      // Handsontable optionally uses moment (date column type) and numbro
      // (numeric column type).  DH uses flatpickr for dates and plain string
      // inputs for numbers, so neither HOT column type is ever activated.
      // Stubs are used instead of IgnorePlugin because HOT imports both via
      // static ESM `import`, which throws at module-init time when ignored.
      // TODO: if DH ever uses HOT "date" or "numeric" column types, replace
      //       these stubs with the real packages.
      new NormalModuleReplacementPlugin(
        /^moment$/,
        path.resolve(__dirname, 'moment-stub.js')
      ),
      new NormalModuleReplacementPlugin(
        /^numbro$/,
        path.resolve(__dirname, 'numbro-stub.js')
      ),
      //
      // ───────────────────────────────────────────────────────────────────────
      new HtmlWebpackPlugin({
        template: './index.html',
        templateParameters: { isDev },
      }),
      new HtmlWebpackPlugin({
        template: './schema_builder.html',
        filename: 'schema_builder.html',
        templateParameters: { isDev },
      }),
      new CopyPlugin({
        // Covers all schema.json and schema.yaml including locales.
        // `env.templatesDir` overrides the source directory for solo builds.
        patterns: [
          {
            context: env.templatesDir || 'templates',
            from: '**/schema.json',
            to: 'templates/[path][name][ext]',
            noErrorOnMissing: true,
          },
          {
            context: env.templatesDir || 'templates',
            from: '**/schema.yaml',
            to: 'templates/[path][name][ext]',
          },
          {
            context: 'images',
            from: '**/*.gif',
            to: 'images/[path][name][ext]',
          },
          {
            from: 'main.html', // OUTDATED???
          },
        ],
      }),
    ],
    module: {
      rules: [
        {
          // Bundle schema.yaml as raw text for the file:// fallback (getSchemaYaml).
          // Only active in dev mode where schemas.js is bundled directly.
          test: /schema\.yaml$/,
          type: 'asset/source',
        },
        { test: /\.xlsx$/, loader: 'webpack-xlsx-loader' },
        {
          test: /\.(c|d|t)sv$/, // load all .csv, .dsv, .tsv files with dsv-loader
          use: ['dsv-loader'], // or dsv-loader?delimiter=,
        },
        {
          test: /\.css$/,
          use: ['style-loader', 'css-loader'],
        },
        {
          test: /\.html$/,
          exclude: [
            path.resolve(__dirname, 'index.html'),
            path.resolve(__dirname, 'schema_builder.html'),
          ],
          type: 'asset/source',
        },
        {
          test: /\.(png|svg|jpg|jpeg|gif)$/i,
          type: 'asset/resource',
          generator: {
            // Will throw a file not found error if ``dist`` folder not in
            // ``{project root}/web/``.
            filename: '../[file]',
            emit: false,
          },
        },
      ],
    },
    devServer: {
      hot: true,
      port: 8081,
      watchFiles: [path.resolve(__dirname, 'index.html')],
    },
  };

  // Difficult to run two webpack instances on a single dev server (i.e., this
  // file, and the other webpack file that builds schemas). So for dev servers,
  // we will stick to a singular build that concatenates both application and
  // schema content. This is fine, because the whole point of having a separate
  // build for schema content was to reduce production build times when users
  // are only editing schema files (and not the rest of the application), but
  // the dev server already gets around this problem through hot loading.
  if (argv.mode === 'development') {
    config.devtool = 'eval-source-map';
    // The external schemas lib is replaced by a direct reference to the
    // schemas entrypoint. When you directly reference the schemas entrypoint in
    // this bundle, a separate schemas library is not needed, because this
    // bundle will now include all schema content as well.
    config.resolve = {
      alias: {
        schemas: path.resolve(__dirname, 'schemas.js'),
      },
    };
    delete config.externals;
    // Need pdf SOPs that schema build previously supplied
    config.plugins.push(
      new CopyPlugin({
        patterns: [
          {
            context: 'templates',
            from: '**/*.pdf',
            to: 'templates/[path][name][ext]',
            noErrorOnMissing: true,   
          },  
        ],
      })
    );
    // False emits don't play nice with dev servers either
    for (const rule of config.module.rules) {
      if (rule.hasOwnProperty('generator')) {
        delete rule.generator.filename;
        delete rule.generator.emit;
      }
    }
  }
  return config;
};
