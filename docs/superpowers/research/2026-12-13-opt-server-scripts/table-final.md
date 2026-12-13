| ms unless noted | base 1 core | patched 1 core | base 32 cores | patched 32 cores |
|---|---|---|---|---|
| Ready, alex (3 servers) p50 | 156.31 | 77.69 | 245.96 | 96.92 |
| Ready, alex p95 | 201.29 | 252.68 | 394.56 | 209.07 |
| Ready, one-server user p50 | 113.63 | 50.76 | 184.8 | 65.98 |
| Herd: 100 sockets connect at once, Ready p50 | 11758.24 | 2005.67 | 1364.47 | 632.36 |
| Herd Ready p95 | 14175.21 | 2895.74 | 1581.4 | 767.26 |
| Herd CPU (s) | 13.99 | 2.71 | 11.32 | 5.8 |
| Send p50 (30 users × 5, 4 rounds) | 683.05 | 384.83 | 169 | 414.56 |
| Send p95 | 815.19 | 565.27 | 219.92 | 673.3 |
| Fan-out send→event p50 | 670.23 | 377.29 | 166.83 | 407.43 |
| Fan-out p99 | 1150.85 | 619.62 | 471 | 714.37 |
| Sends phase CPU (s, 600 sends) | 21.07 | 9.05 | 39.72 | 30.38 |
| History page (50) p50 | 295.26 | 14.13 | 51.94 | 49.76 |
| History p95 | 386.39 | 33.77 | 85.8 | 75.58 |
| Server search ?q p50 | 190.14 | 51.6 | 83.92 | 102.68 |
| Server search from+has:media p50 | 329.85 | 420.49 | 119.36 | 113.06 |
| Search everywhere p50 | 22.04 | 29.16 | 89.71 | 30.8 |
| Builds newest p50 | 16.82 | 15.2 | 97.16 | 107.06 |
| Builds sort=updated p50 | 97.33 | 95.88 | 64.56 | 46.25 |
| Builds sort=comments p50 | 104.96 | 109.18 | 34.57 | 30.6 |
| Builds facets p50 | 92.08 | 87.56 | 20.61 | 14.16 |
| Builds facets ?q p50 | 421.24 | 332.43 | 78.13 | 63.43 |
| Builds list ?q p50 | 577.83 | 275.62 | 99.75 | 52.83 |
| /builds/search p50 | 520.92 | 258.58 | 64.84 | 43.33 |
| Mark read p50 (180 at once) | 511.09 | 196.42 | 59.2 | 162.07 |
| Idle 10 s after, 100 sockets open: CPU % | 23 | 0.2 | 26.6 | 0.3 |
| RSS at end (MB) | 94.3 | 100.9 | 106.6 | 110.6 |
| **Whole run CPU (s)** | 56.98 | 21.46 | 88.61 | 66.87 |
| Peak RSS (MB) | 100.2 | 100.9 | 107.3 | 110.6 |
