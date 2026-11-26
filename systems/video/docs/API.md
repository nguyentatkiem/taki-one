# Hợp đồng API nội bộ /api/v1

Sinh tự động từ route đã đăng ký (`pnpm docs:api`). Đây là hợp đồng nội bộ, không phải tài liệu API của TikTok, Facebook hay nhà cung cấp.

## Quy ước
- Thành công: `{data, meta:{request_id, next_cursor}}`. Lỗi: `{error:{code,message,field_errors,retryable}, request_id}`.
- 400 sai input, 401 chưa đăng nhập, 403 mất quyền, 404 ngoài phạm vi, 409 xung đột phiên bản, 422 vi phạm nghiệp vụ, 429 giới hạn, 503 nhà cung cấp không sẵn sàng.
- Danh sách: `limit` mặc định 25, tối đa 100, `cursor` lấy từ `meta.next_cursor`.
- Mutation cần cookie phiên + header `x-tva-client: web`; thao tác tạo việc cần `Idempotency-Key`; sửa bản ghi gửi `expected_revision`.
- Workspace lấy từ phiên đăng nhập; mọi truy vấn kiểm phạm vi kênh ở server.

Tổng số endpoint: 187

## agent-types
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/agent-types` |
| POST | `/api/v1/agent-types` |

## agents
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/agents` |
| POST | `/api/v1/agents` |
| GET | `/api/v1/agents/:id` |
| POST | `/api/v1/agents/:id/activate` |
| PUT | `/api/v1/agents/:id/config` |
| GET | `/api/v1/agents/:id/estimate` |
| POST | `/api/v1/agents/:id/pause` |
| POST | `/api/v1/agents/:id/resume` |
| POST | `/api/v1/agents/:id/runs` |
| POST | `/api/v1/agents/:id/stop` |
| POST | `/api/v1/agents/:id/test-run` |
| GET | `/api/v1/agents/options` |

## analytics
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/analytics/agents` |
| GET | `/api/v1/analytics/channels` |
| GET | `/api/v1/analytics/costs` |
| GET | `/api/v1/analytics/costs/runs/:runId` |
| GET | `/api/v1/analytics/export.csv` |
| POST | `/api/v1/analytics/import` |
| GET | `/api/v1/analytics/publications` |
| GET | `/api/v1/analytics/styles` |
| GET | `/api/v1/analytics/summary` |
| POST | `/api/v1/analytics/sync` |
| GET | `/api/v1/analytics/topics` |
| GET | `/api/v1/analytics/videos` |

## approvals
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/approvals` |
| GET | `/api/v1/approvals/:id` |
| PATCH | `/api/v1/approvals/:id` |
| POST | `/api/v1/approvals/:id/decide` |
| POST | `/api/v1/approvals/bulk-decide` |
| GET | `/api/v1/approvals/reviewers` |

## assets
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/assets` |
| POST | `/api/v1/assets` |
| GET | `/api/v1/assets/:id` |
| PATCH | `/api/v1/assets/:id` |
| DELETE | `/api/v1/assets/:id` |
| POST | `/api/v1/assets/:id/archive` |
| GET | `/api/v1/assets/:id/download` |
| POST | `/api/v1/assets/:id/restore` |
| POST | `/api/v1/assets/check-usage` |
| GET | `/api/v1/assets/summary` |
| POST | `/api/v1/assets/upload` |

## audit
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/audit` |

## auth
| Method | Đường dẫn |
|---|---|
| POST | `/api/v1/auth/login` |
| POST | `/api/v1/auth/logout` |

## brands
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/brands` |
| POST | `/api/v1/brands` |
| GET | `/api/v1/brands/:id` |
| PATCH | `/api/v1/brands/:id` |
| POST | `/api/v1/brands/:id/archive` |

## brands-meta
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/brands-meta/managers` |

## budgets
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/budgets` |
| PUT | `/api/v1/budgets` |
| DELETE | `/api/v1/budgets/:id` |

## channels
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/channels` |
| POST | `/api/v1/channels` |
| GET | `/api/v1/channels/:id` |
| PATCH | `/api/v1/channels/:id` |
| POST | `/api/v1/channels/:id/agents` |
| DELETE | `/api/v1/channels/:id/agents/:assignmentId` |
| POST | `/api/v1/channels/:id/archive` |

## config-layers
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/config-layers/:scope/:scopeId` |
| PUT | `/api/v1/config-layers/:scope/:scopeId` |

## connections
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/connections` |
| POST | `/api/v1/connections` |
| POST | `/api/v1/connections/:id/disconnect` |
| POST | `/api/v1/connections/:id/test` |

## experiments
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/experiments` |
| POST | `/api/v1/experiments` |
| GET | `/api/v1/experiments/:id` |
| PATCH | `/api/v1/experiments/:id` |
| POST | `/api/v1/experiments/:id/adopt` |
| POST | `/api/v1/experiments/:id/approve` |
| POST | `/api/v1/experiments/:id/evaluate` |
| POST | `/api/v1/experiments/:id/reject` |
| POST | `/api/v1/experiments/:id/rollback` |
| POST | `/api/v1/experiments/:id/rollout` |
| POST | `/api/v1/experiments/:id/start` |
| POST | `/api/v1/experiments/:id/stop` |
| GET | `/api/v1/experiments/options` |

## health
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/health` |

## incidents
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/incidents` |
| POST | `/api/v1/incidents/:id/ack` |
| POST | `/api/v1/incidents/:id/resolve` |

## learning
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/learning/proposals` |

## me
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/me` |
| POST | `/api/v1/me/password` |

## media
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/media` |

## members
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/members` |
| POST | `/api/v1/members` |
| PATCH | `/api/v1/members/:id` |
| DELETE | `/api/v1/members/:id` |

## notifications
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/notifications` |
| POST | `/api/v1/notifications/:id/read` |
| POST | `/api/v1/notifications/:id/resolve` |

## operations
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/operations/jobs` |

## opportunities
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/opportunities` |
| POST | `/api/v1/opportunities` |
| GET | `/api/v1/opportunities/:id` |
| PATCH | `/api/v1/opportunities/:id` |
| POST | `/api/v1/opportunities/:id/assign` |
| POST | `/api/v1/opportunities/:id/score` |
| POST | `/api/v1/opportunities/:id/variants` |

## overview
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/overview` |

## publications
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/publications` |
| POST | `/api/v1/publications` |
| GET | `/api/v1/publications/:id` |
| PATCH | `/api/v1/publications/:id` |
| POST | `/api/v1/publications/:id/cancel` |
| POST | `/api/v1/publications/:id/confirm-manual` |
| POST | `/api/v1/publications/:id/export` |
| POST | `/api/v1/publications/:id/metrics` |
| POST | `/api/v1/publications/:id/reconcile` |
| GET | `/api/v1/publications/channels` |
| GET | `/api/v1/publications/eligible-versions` |

## publish-policies
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/publish-policies` |
| PUT | `/api/v1/publish-policies/:id` |

## radar
| Method | Đường dẫn |
|---|---|
| PATCH | `/api/v1/radar/analyses/:id` |
| GET | `/api/v1/radar/competitors` |
| POST | `/api/v1/radar/competitors` |
| GET | `/api/v1/radar/competitors/:id` |
| PATCH | `/api/v1/radar/competitors/:id` |
| POST | `/api/v1/radar/competitors/:id/archive` |
| POST | `/api/v1/radar/competitors/:id/collect` |
| POST | `/api/v1/radar/competitors/bulk` |
| POST | `/api/v1/radar/competitors/import` |
| GET | `/api/v1/radar/discover` |
| GET | `/api/v1/radar/jobs/:id` |
| GET | `/api/v1/radar/references` |
| POST | `/api/v1/radar/references` |
| GET | `/api/v1/radar/references/:id` |
| POST | `/api/v1/radar/references/:id/analyze` |
| POST | `/api/v1/radar/references/:id/save` |
| POST | `/api/v1/radar/references/:id/snapshots` |
| POST | `/api/v1/radar/sources` |
| POST | `/api/v1/radar/sources/:id/collect` |

## runs
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/runs` |
| GET | `/api/v1/runs/:id` |
| POST | `/api/v1/runs/:id/cancel` |
| POST | `/api/v1/runs/:id/steps/:stepKey/retry` |

## search
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/search` |

## session
| Method | Đường dẫn |
|---|---|
| POST | `/api/v1/session/workspace` |

## skill-test-runs
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/skill-test-runs/:id` |

## skill-versions
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/skill-versions` |
| GET | `/api/v1/skill-versions/:id` |
| PATCH | `/api/v1/skill-versions/:id` |
| DELETE | `/api/v1/skill-versions/:id` |
| POST | `/api/v1/skill-versions/:id/deprecate` |
| POST | `/api/v1/skill-versions/:id/release` |
| POST | `/api/v1/skill-versions/:id/test` |

## skills
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/skills` |
| POST | `/api/v1/skills` |
| GET | `/api/v1/skills/:id` |
| POST | `/api/v1/skills/:id/clone` |
| POST | `/api/v1/skills/:id/versions` |
| POST | `/api/v1/skills/extract` |

## style-previews
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/style-previews/:id` |

## style-versions
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/style-versions` |
| GET | `/api/v1/style-versions/:id` |
| PATCH | `/api/v1/style-versions/:id` |
| POST | `/api/v1/style-versions/:id/deprecate` |
| POST | `/api/v1/style-versions/:id/preview` |
| POST | `/api/v1/style-versions/:id/release` |
| GET | `/api/v1/style-versions/compare` |

## styles
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/styles` |
| POST | `/api/v1/styles` |
| GET | `/api/v1/styles/:id` |
| POST | `/api/v1/styles/:id/versions` |
| GET | `/api/v1/styles/resolve` |

## system
| Method | Đường dẫn |
|---|---|
| POST | `/api/v1/system/emergency-stop` |
| GET | `/api/v1/system/status` |

## video-versions
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/video-versions/:id` |
| GET | `/api/v1/video-versions/:id/comments` |
| POST | `/api/v1/video-versions/:id/comments` |
| PATCH | `/api/v1/video-versions/:id/payload` |

## videos
| Method | Đường dẫn |
|---|---|
| GET | `/api/v1/videos` |
| POST | `/api/v1/videos` |
| GET | `/api/v1/videos/:id` |
| PATCH | `/api/v1/videos/:id` |
| POST | `/api/v1/videos/:id/archive` |
| POST | `/api/v1/videos/:id/runs` |
| POST | `/api/v1/videos/:id/scenes/:sceneId/regenerate` |
| PUT | `/api/v1/videos/:id/script` |
| POST | `/api/v1/videos/:id/stage` |
| POST | `/api/v1/videos/bulk` |
| GET | `/api/v1/videos/estimate` |
