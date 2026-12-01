# IWTC Web Analytics 방문 집계

IWTC는 `GET /api/traffic/iwtc`의 공개 집계를 서버 내부에서 조회한다.
Cloudflare API 토큰과 PostgreSQL 연결은 기존 `default/web-app`에만 둔다.
IWTC frontend의 `/api/traffic`은 다음 내부 주소를 사용한다.

```text
IWTC_TRAFFIC_API_URL=http://web-service.default.svc.cluster.local/api/traffic/iwtc
```

## 사이트 식별과 저장 범위

- `main`: 기존 `CLOUDFLARE_WEB_ANALYTICS_SITE_TAG`, `ddongmy.com`.
- `iwtc`: `CLOUDFLARE_WEB_ANALYTICS_IWTC_SITE_TAG`, `iwtc.ddongmy.com`.
- 두 경로 모두 계정 RUM 데이터셋의 `bot: 0`과 정확한 siteTag·hostname을 조회한다.
- 누적 값은 기존 `site_rum_visit_stats`의 계정·siteTag·hostname·한국 날짜 키로 구분한다.
  새 마이그레이션이나 IWTC 데이터베이스 권한이 필요하지 않다.
- IWTC를 설정하지 않은 경우 IWTC 통계는 unavailable이다. 메인 통계로 대체하지 않는다.
- 사이트 개설 이전이나 비콘이 동작하지 않은 기간의 방문을 새로 복원하는 작업은 아니다.
  Cloudflare에 남아 있는 기록만 가져온다.

## 배포 전

1. Cloudflare Web Analytics에서 **IWTC 사이트**를 열고 주소의 `siteTag~in` 값을 확인한다.
   수동 비콘의 `data-cf-beacon.token`은 별도 값이므로 대신 쓰지 않는다.
2. 확인한 공개 사이트 식별자를 `k8s/iwtc-web-analytics-config.yaml`에 넣는다.
   API 토큰과 Account ID는 기존 `web-app-cloudflare` Secret을 사용한다.
3. 메인 analytics API가 포함된 이미지를 먼저 배포한 뒤 IWTC frontend를 배포한다.
   ConfigMap의 env 값 변경은 Pod가 재생성될 때 읽히므로 배포 이미지 전환까지 확인한다.
4. 메인 앱의 새 이미지에서 읽기 전용 사전 확인을 실행할 수 있다.

```bash
sudo k3s kubectl -n default exec deployment/web-app -c web -- \
  env CLOUDFLARE_TRAFFIC_SITE=iwtc node scripts/verify-cloudflare-traffic.cjs
```

## 과거 기록 저장

`job.yaml`은 IWTC만 대상으로 하는 일회성 작업이다. 메인 backfill Job과 이름이 다르다.
템플릿의 `REPLACE_WITH_DEPLOYED_COMMIT_SHA`를 배포 성공한 메인 앱 SHA로 바꾼 후 실행한다.

```bash
sudo k3s kubectl -n default create -f /tmp/iwtc-traffic-backfill.yaml
sudo k3s kubectl -n default wait \
  --for=condition=complete --timeout=15m job/iwtc-traffic-backfill
sudo k3s kubectl -n default logs job/iwtc-traffic-backfill -c backfill
```

성공 로그의 `site: 'iwtc'`, 조회 날짜 범위, 저장 일수와 누적 값을 확인한다.
중간에는 날짜별 진행 로그가 없으며, 전체 조회 후 단일 DB 트랜잭션으로 저장한다.
같은 날짜를 다시 실행해도 절대 방문 수를 갱신하므로 중복 가산하지 않는다.
실패 시 기존 Job의 상태와 로그부터 확인하고, 자동 삭제·재생성을 하지 않는다.

## 운영 확인

- 메인 `/api/traffic`과 IWTC `/api/traffic/iwtc`의 값이 각각의 대시보드 조건과 맞는지 확인한다.
- IWTC 외부 `/api/traffic`과 홈페이지에 오늘·최근 30일·누적·시작일이 표시되는지 확인한다.
- 기존 `site-traffic-finalizer`는 한국 시간 00:40에 설정된 두 사이트를 각각 확정한다.
  한 사이트가 실패해도 다른 사이트 저장을 시도한다. 일부 실패는 HTTP 503으로 반환하므로
  기존 CronJob의 제한된 재시도가 수행되며 성공한 사이트는 멱등적으로 갱신된다.
- 메인 앱이 응답하지 않으면 IWTC 방문 통계만 숨겨진다. 게임 기능이나 backend API는
  이 통계 endpoint를 기다리지 않는다.
