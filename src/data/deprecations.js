// Known outdated actions and runner images. Keep this list conservative: only
// entries GitHub has deprecated, retired or archived.

/** action -> { min: lowest major that is fine, severity, note } */
export const ACTION_MINIMUMS = {
  'actions/checkout': { min: 4, severity: 'medium', note: 'v1-v3 run on Node 12/16, which GitHub removed from runners' },
  'actions/setup-node': { min: 4, severity: 'medium', note: 'v1-v3 run on Node 12/16, which GitHub removed from runners' },
  'actions/setup-python': { min: 5, severity: 'medium', note: 'v1-v4 run on deprecated Node versions' },
  'actions/setup-java': { min: 4, severity: 'medium', note: 'v1-v3 run on deprecated Node versions' },
  'actions/setup-go': { min: 5, severity: 'medium', note: 'v1-v4 run on deprecated Node versions' },
  'actions/setup-dotnet': { min: 4, severity: 'medium', note: 'v1-v3 run on deprecated Node versions' },
  'actions/github-script': { min: 7, severity: 'medium', note: 'v1-v6 run on deprecated Node versions' },
  'actions/cache': { min: 4, severity: 'high', note: 'old versions use the retired cache service and fail or skip caching' },
  'actions/upload-artifact': { min: 4, severity: 'high', note: 'v1-v3 were shut down; jobs using them fail' },
  'actions/download-artifact': { min: 4, severity: 'high', note: 'v1-v3 were shut down; jobs using them fail' },
  'actions/upload-pages-artifact': { min: 3, severity: 'high', note: 'v1-v2 depend on the retired artifact actions' },
  'actions/deploy-pages': { min: 4, severity: 'high', note: 'v1-v3 depend on the retired artifact actions' },
  'actions/stale': { min: 9, severity: 'low', note: 'older versions run on deprecated Node versions' },
  'actions/labeler': { min: 5, severity: 'low', note: 'older versions run on deprecated Node versions' },
};

/** Actions that are archived or unmaintained regardless of version. */
export const ARCHIVED_ACTIONS = [
  { match: /^actions\/create-release$/, note: 'archived by GitHub; use the gh CLI or a maintained release action' },
  { match: /^actions\/upload-release-asset$/, note: 'archived by GitHub; use the gh CLI or a maintained release action' },
  { match: /^actions\/setup-ruby$/, note: 'archived; use ruby/setup-ruby' },
  { match: /^actions\/setup-elixir$/, note: 'archived; use erlef/setup-beam' },
  { match: /^actions-rs\//, note: 'actions-rs is archived and unmaintained' },
];

/** Hosted runner images that GitHub has retired. Jobs using them never start. */
export const RETIRED_RUNNERS = {
  'ubuntu-16.04': 'retired',
  'ubuntu-18.04': 'retired',
  'ubuntu-20.04': 'retired in April 2025',
  'windows-2016': 'retired',
  'windows-2019': 'retired in June 2025',
  'macos-10.15': 'retired',
  'macos-11': 'retired',
  'macos-12': 'retired',
  'macos-13': 'retired in late 2025',
};

/** Workflow commands that were deprecated or disabled. */
export const DEPRECATED_COMMANDS = [
  { match: /::set-output\b/, severity: 'medium', note: '`::set-output` is deprecated; write to $GITHUB_OUTPUT instead' },
  { match: /::save-state\b/, severity: 'medium', note: '`::save-state` is deprecated; write to $GITHUB_STATE instead' },
  { match: /::set-env\b/, severity: 'high', note: '`::set-env` is disabled; write to $GITHUB_ENV instead' },
  { match: /::add-path\b/, severity: 'high', note: '`::add-path` is disabled; write to $GITHUB_PATH instead' },
];
