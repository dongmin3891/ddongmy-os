# Web Analytics 방문 통계 전환과 백필

홈페이지에 표시하는 오늘·최근 30일·누적 방문 수는 `ddongmy.com`의 Web Analytics
데이터를 `bot: 0`으로 조회한다. `visits`는 방문 횟수이며 중복 없는 사람 수를 뜻하지
않는다. Cloudflare가 봇으로 식별한 트래픽을 제외한 통계이며 샘플링이 적용될 수 있다.

누적은 새 `public.site_rum_visit_stats` 테이블에만 저장한다. 기존
`public.site_visit_stats`의 edge visits는 변경하거나 합산하지 않는다. 같은 날짜를
다시 조회하면 절대값을 교체하므로 백필을 반복해도 중복 증가하지 않는다.

이 Job은 Argo CD가 감시하는 `k8s/` 밖에 둔 수동 실행 전용 리소스다. 운영 image에
백필과 읽기 전용 검증 스크립트가 번들로 포함된다. Secret 값을 로그에 출력하거나
임시 manifest에 복사하지 않는다.

## 1. 계정 권한과 사이트 식별자 준비

Cloudflare API 토큰에는 `Account > Account Analytics > Read` 권한과 해당 계정에
대한 접근 권한이 필요하다. 기존 Zone Analytics 토큰이 이 권한도 갖는지는 따로 확인한다.
비밀값은 운영 Secret에 저장하며 Git, PR, 채팅 또는 로그에 넣지 않는다.

`Account ID`는 기존 Zone ID와 다르다. `Web Analytics Site Tag`도 HTML에 삽입한
공개 beacon token과 별도 값이다. Cloudflare 대시보드의 해당 사이트 조회 요청 또는
사이트 목록 API의 `site_tag`로 확인한다. 사이트 목록 API를 사용하는 설정 담당자에게는
`Account Settings Read` 권한도 필요하지만 방문 통계 조회 토큰의 필수 권한은 아니다.

준비할 Secret key:

- `default/web-app-db`: `DATABASE_URL`
- `default/web-app-cloudflare`: `CLOUDFLARE_ANALYTICS_API_TOKEN`,
  `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_WEB_ANALYTICS_SITE_TAG`
- `default/web-app-traffic-finalizer`: 기존 `SITE_TRAFFIC_FINALIZE_SECRET` 유지

## 2. 운영 전 읽기 전용 검증

변경 브랜치를 체크아웃한 신뢰할 수 있는 환경에 Cloudflare 환경변수 세 개를 주입하고
다음 명령을 실행한다. 스크립트는 `.env.local`을 자동으로 읽지 않으므로 실행 환경에
환경변수를 명시적으로 전달한다.

```bash
npm ci
npm run traffic:verify
```

이 명령은 DB에 접속하지 않는다. RUM 데이터셋 접근 가능 여부, 보관 기간,
한 번의 조회 허용 기간을 확인한 뒤 실제 오늘·최근 30일 봇 제외 방문 수를 조회한다.
정상 종료와 출력값을 확인해야 운영 전환 준비가 끝난 것이다. 권한이나 응답 오류가
발생하면 배포 전에 원인을 해결한다. 조회 실패를 방문 수 0으로 처리하지 않는다.

## 3. 스키마 적용 및 배포

홈서버에서 아직 적용하지 않은 migration만 번호순으로 실행한다. 기존 `003`까지
적용되어 있다면 이번에 필요한 파일은 `004`다.

```bash
kubectl exec -i -n database postgres-0 -- \
  psql -U postgres -d ddongmy -v ON_ERROR_STOP=1 \
  < database/migrations/004_create_site_rum_visit_stats.sql
```

검증한 토큰·계정·사이트 식별자와 새 테이블이 준비된 뒤 변경을 배포한다. GitHub Actions의
품질 검사 및 image 빌드, Argo CD 반영, `web-app` Pod의 Ready 상태를 확인한다.

운영 image에서도 Secret을 출력하지 않고 같은 검증을 실행할 수 있다.

```bash
kubectl exec deployment/web-app -- node scripts/verify-cloudflare-traffic.cjs
```

새 설정이 없거나 API가 실패하면 방문 통계만 숨긴다. 누적 저장소만 실패하면 오늘·최근
30일은 표시하고 누적은 숨긴다. 기존 edge 수치로 자동 대체하지 않는다.

## 4. 과거 일별 집계 백필

Cloudflare의 최근 6개월 범위 중 데이터셋 보관 기간이 허용하는 완료된 KST 날짜를
조회한다. 오늘의 진행 중 집계는 홈페이지 조회가 저장한다. 오래된 데이터는 샘플링에
따른 추정치일 수 있으며 보관 범위를 벗어난 날짜는 복구하지 않는다.

1. `job.yaml`을 임시 복사하고 `REPLACE_WITH_DEPLOYED_COMMIT_SHA`를 현재
   `web-app` Deployment와 같은 image tag로 교체한다.
2. 원본 manifest에는 실행 당시 SHA를 커밋하지 않는다.

SHA를 교체한 임시 manifest를 사용해 Job을 한 번 생성한다.

```bash
kubectl create -f /tmp/site-traffic-backfill-job.yaml
kubectl wait --for=condition=complete --timeout=15m job/site-traffic-backfill
kubectl logs job/site-traffic-backfill
```

실패하면 Job log에 실패한 KST 날짜 또는 DB 오류가 기록되고 non-zero로 종료된다.
원인을 해결한 뒤 기존 Job을 삭제하고 같은 image로 다시 생성할 수 있다. UPSERT는
Cloudflare 절대값을 사용하므로 재실행해도 중복 증가하지 않는다.

기존 `site-traffic-finalizer` CronJob은 한국 시간 00:40에 전날의 새 RUM 집계를 확정한다.
IWTC 사이트 식별자도 설정되어 있으면 같은 작업이 각 사이트를 별도로 조회·저장한다.
IWTC의 설정과 별도 백필 Job은 [IWTC 운영 절차](../iwtc-traffic-backfill/README.md)를 참고한다.
누적 시작일은 가장 이른 저장 날짜이며, 그 이후의 누락이 없다는 보증은 아니다. CronJob
실패나 서버 중단 뒤에는 보관 기간 안에 백필을 다시 실행한다.

## 5. 공개 응답 확인

`/api/traffic`에서 `todayVisits`, `lastThirtyDaysVisits`, `totalVisits`, `totalSince`를
확인한다. `totalSince`는 누적 시작일이며 홈페이지에도 표시한다. Cloudflare 대시보드와
비교할 때 같은 Site Tag·Host·봇 제외 조건 및 KST 기간을 사용한다. 대시보드의
"지난 24시간"은 홈페이지의 "오늘 00:00부터"와 다른 범위다.

Next.js의 기존 `no-store` 정책은 유지한다. 별도 Worker에 이전 응답이 남아 있다면 해당
캐시 만료 또는 삭제 후 새 응답 계약으로 확인한다.

## 정리

성공 확인 후 즉시 삭제할 수 있다.

```bash
kubectl delete job site-traffic-backfill
```

수동으로 삭제하지 않아도 완료 후 24시간이 지나면 TTL controller가 정리한다.

## 공식 참고

- [Web Analytics 개요](https://developers.cloudflare.com/web-analytics/)
- [봇 제외 등 필터 기준](https://developers.cloudflare.com/web-analytics/data-metrics/dimensions/)
- [방문 수의 정의](https://developers.cloudflare.com/web-analytics/data-metrics/high-level-metrics/)
- [보관 기간과 샘플링](https://developers.cloudflare.com/web-analytics/faq/)
- [API 토큰 권한](https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/)
- [데이터셋 한도 확인](https://developers.cloudflare.com/analytics/graphql-api/features/discovery/settings/)
