/**
 * This file was automatically generated based on your preset configuration.
 *
 * For better type checking and IntelliSense:
 * 1. Install azion config as dev dependency:
 *    npm install -D @aziontech/config
 *
 * 2. Use defineConfig:
 *    import { defineConfig } from '@aziontech/config'
 *
 * 3. Replace the configuration with defineConfig:
 *    export default defineConfig({
 *      // Your configuration here
 *    })
 *
 * For more configuration options, visit:
 * https://github.com/aziontech/lib/tree/main/packages/config
 */

module.exports = {
  version: 4,
  build: {
    preset: 'opennextjs',
    polyfills: true
  },
  storage: [
    {
      name: 'porto-20261208174800',
      prefix: '20261223191836',
      dir: './.edge/assets',
      workloadsAccess: 'read_write'
    }
  ],
  connectors: [
    {
      name: 'porto',
      active: true,
      type: 'storage',
      attributes: {
        bucket: 'porto-20261208174800',
        prefix: '20261223191836'
      }
    }
  ],
  functions: [
    {
      name: 'porto',
      path: './functions/worker.js',
      bindings: {
        storage: {
          bucket: 'porto-20261208174800',
          prefix: '20261223191836'
        }
      }
    }
  ],
  firewall: [
    {
      name: 'porto',
      active: true,
      // Set Rate Limit needs a firewall module; Network Shield is one of them.
      networkProtection: true,
      rules: [
        {
          // Covers the admin login and the sign-in Server Action. Next.js also
          // runs a Server Action posted to other page URLs, so every POST counts
          // except the /oauth/ route handlers, which clients call server to server.
          // Dots, escapes and backslashes are not exempt: they can change the route.
          name: 'Limit credential submissions per client IP',
          active: true,
          criteria: [
            {
              variable: '${request_method}',
              conditional: 'if',
              operator: 'is_equal',
              argument: 'POST'
            },
            {
              variable: '${request_uri}',
              conditional: 'and',
              operator: 'does_not_match',
              argument: '^/oauth/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*/?(\\?.*)?$'
            }
          ],
          behaviors: [
            {
              type: 'set_rate_limit',
              attributes: {
                type: 'minute',
                limitBy: 'client_ip',
                averageRateLimit: '20'
              }
            }
          ]
        }
      ]
    }
  ],
  applications: [
    {
      name: 'porto',
      cache: [
        {
          name: 'porto',
          browser: {
            maxAgeSeconds: 7200
          },
          edge: {
            maxAgeSeconds: 7200
          }
        }
      ],
      rules: {
        request: [
          {
            name: 'Redirect HTTP to HTTPS',
            description: 'Never serve the application over plain HTTP',
            active: true,
            criteria: [
              [
                {
                  variable: '${uri}',
                  conditional: 'if',
                  operator: 'matches',
                  argument: '^/'
                }
              ]
            ],
            behaviors: [
              {
                type: 'redirect_http_to_https'
              }
            ]
          },
          {
            name: 'Set storage origin for all requests _next_static and set cache policy',
            description:
              'Serve Next.js static assets through edge connector and set cache policy',
            active: true,
            criteria: [
              [
                {
                  variable: '${uri}',
                  conditional: 'if',
                  operator: 'matches',
                  argument: '^/_next/static/'
                }
              ]
            ],
            behaviors: [
              {
                type: 'set_connector',
                attributes: {
                  value: 'porto'
                }
              },
              {
                type: 'set_cache_policy',
                attributes: {
                  value: 'porto'
                }
              },
              {
                type: 'deliver'
              }
            ]
          },
          {
            name: 'Deliver Static Assets and set cache policy',
            description:
              'Serve static assets through edge connector and set cache policy',
            active: true,
            criteria: [
              [
                {
                  variable: '${uri}',
                  conditional: 'if',
                  operator: 'matches',
                  argument:
                    '.(css|js|ttf|woff|woff2|pdf|svg|jpg|jpeg|gif|bmp|png|ico|mp4|json)$'
                },
                {
                  variable: '${uri}',
                  conditional: 'and',
                  operator: 'is_not_equal',
                  argument: '/oauth/jwks.json'
                }
              ]
            ],
            behaviors: [
              {
                type: 'set_connector',
                attributes: {
                  value: 'porto'
                }
              },
              {
                type: 'set_cache_policy',
                attributes: {
                  value: 'porto'
                }
              },
              {
                type: 'deliver'
              }
            ]
          },
          {
            name: 'Execute Function',
            description: 'Execute function for all requests',
            active: true,
            criteria: [
              [
                {
                  variable: '${uri}',
                  conditional: 'if',
                  operator: 'matches',
                  argument: '^/'
                }
              ]
            ],
            behaviors: [
              {
                type: 'run_function',
                attributes: {
                  value: 'porto'
                }
              },
              {
                type: 'forward_cookies'
              }
            ]
          }
        ]
      },
      functionsInstances: [
        {
          name: 'porto',
          ref: 'porto'
        }
      ]
    }
  ],
  workloads: [
    {
      name: 'porto',
      active: true,
      infrastructure: 1,
      domains: ['porto-preview.azion.app'],
      deployments: [
        {
          name: 'porto',
          current: true,
          active: true,
          strategy: {
            type: 'default',
            attributes: {
              application: 'porto',
              firewall: 'porto'
            }
          }
        }
      ]
    }
  ]
}
