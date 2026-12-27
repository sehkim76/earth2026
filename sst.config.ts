/// <reference path="./.sst/platform/config.d.ts" />

export default $config({
    app(input) {
        return {
            name: "armissionweb-nextjs",
            home: "aws",
            providers: {
                //aws: { region: "ap-northeast-2", profile: "busanjin" },
                aws: { region: "ap-northeast-2", profile: process.env.NEXT_PUBLIC_SST_AWS_PROFILE },
            },
            removal: input.stage === "production" ? "retain" : "remove",
        };
    },

    async run() {
        // 키 없이 배포하면 아무도 로그인할 수 없으므로 배포를 멈춘다.
        const loginKeys = Object.fromEntries(
            ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "KAKAO_CLIENT_ID", "KAKAO_CLIENT_SECRET"].map((name) => {
                const value = process.env[name];
                if (!value) throw new Error(`${name} 값이 없습니다. .env.production에 넣어 주세요.`);
                return [name, value];
            }),
        );

        // SST가 이미지·캐시용 보조 함수의 버전을 20으로 고정해 두어서, 모든 서버 함수를 여기서 한 번에 바꾼다.
        $transform(sst.aws.Function, (args) => {
            args.runtime = "nodejs22.x";
        });

        // 배포마다 에셋 전체를 다시 올리는 SST 버그를 피해 바뀐 파일만 올린다. new Nextjs보다 먼저 불러야 한다.
        const { skipUnchangedAssets } = await import("./scripts/sst-skip-unchanged-assets.mjs");
        skipUnchangedAssets($util, $cli.paths.work);

        // 국가 선포 투표 마감 정산: 주기 Cron 대신 선포마다 마감 시각에 1회 예약 실행한다
        // (1분·1시간 Cron은 Neon DB를 주기적으로 깨워 컴퓨트 한도를 소모했다).
        const voteSettle = $app.stage === "production" ? (() => {
            const engine = "libquery_engine-rhel-openssl-3.0.x.so.node";
            const scheduleArn = $interpolate`arn:aws:scheduler:${aws.getRegionOutput().name}:${aws.getCallerIdentityOutput().accountId}:schedule/default/nation-vote-*`;
            const role = new aws.iam.Role("NationVoteSchedulerRole", {
                assumeRolePolicy: JSON.stringify({
                    Version: "2012-10-17",
                    Statement: [{ Effect: "Allow", Principal: { Service: "scheduler.amazonaws.com" }, Action: "sts:AssumeRole" }],
                }),
            });
            const schedulePermissions = [
                { actions: ["scheduler:CreateSchedule"], resources: [scheduleArn] },
                { actions: ["iam:PassRole"], resources: [role.arn] },
            ];
            const fn = new sst.aws.Function("NationVoteSettle", {
                handler: "src/lib/nation-ratification.handler",
                architecture: "x86_64",
                timeout: "60 seconds",
                nodejs: {
                    format: "cjs",
                    esbuild: { define: { "import.meta.url": JSON.stringify("file:///var/task/index.js") } },
                },
                environment: {
                    DATABASE_URL: process.env.DATABASE_URL!,
                    PRISMA_QUERY_ENGINE_LIBRARY: `/var/task/${engine}`,
                    NATION_SCHEDULER_ROLE_ARN: role.arn,
                    NATION_SCHEDULER_REGION: aws.getRegionOutput().name,
                },
                permissions: schedulePermissions,
                copyFiles: [{ from: `src/generated/prisma/${engine}`, to: engine }],
            });
            new aws.iam.RolePolicy("NationVoteSchedulerInvoke", {
                role: role.id,
                policy: $jsonStringify({
                    Version: "2012-10-17",
                    Statement: [{ Effect: "Allow", Action: "lambda:InvokeFunction", Resource: fn.arn }],
                }),
            });
            return { fn, role, schedulePermissions };
        })() : null;

        const site = new sst.aws.Nextjs("Web", {
        path: ".",
        // 운영 도메인은 production 스테이지에만 연결한다 (검증용 스테이지가 같은 도메인을 점유하지 않게).
        domain:
          $app.stage === "production"
            ? {
                name: "tribes.oceanwalk.kr",
                dns: false,
                cert: "arn:aws:acm:us-east-1:022520097536:certificate/489b1fdb-6a39-404e-9148-1c9fb3004e9a",
              }
            : undefined,

        server: {
            architecture: "x86_64",
            // /api/route 장거리 라우팅용 (CloudFront 상한 120초 이내).
            timeout: "110 seconds",
            memory: "2048 MB",
        },
        // SST 기본값(3.9.14)은 Next 16.5를 묶지 못한다.
        openNextVersion: "4.3.1",
        // 서버 함수는 Neon DB와 같은 리전(싱가포르)에 둔다. 서울에 두면 쿼리마다 서울↔싱가포르 왕복이 붙는다.
        // CloudFront·S3·도메인은 그대로이고 서버 함수만 이 리전에 배포된다.
        // (SST 3.19.x부터 함수 URL에 lambda:InvokeFunction 권한도 만들어 새 리전 함수의 403을 막는다.)
        regions: ["ap-southeast-1"],

        // 정적 에셋 업로드 옵션 (.open-next/assets 기준 glob).
        // SST는 fileOptions를 역순으로 처리하므로 뒤쪽 항목이 우선한다.
        // 매칭된 파일은 기본 cacheControl을 받지 않으므로 반드시 명시한다.
        // _next/** (해시 파일)는 매칭하지 않아 기본 immutable 1년이 유지된다.
        assets: {
            fileOptions: [
                // 해시 없는 공개 에셋: 브라우저 1시간, CloudFront 1일 (+SWR 1일).
                {
                    files: [
                        "markers/**",
                        "map-assets/**",
                        "boundaries/**",
                        "walkable/**",
                        "*.png",
                    ],
                    cacheControl: "public,max-age=3600,s-maxage=86400,stale-while-revalidate=86400",
                },
                // .topojson은 기본 매핑이 없어 octet-stream으로 올라가 CloudFront 압축이 안 됨 → JSON으로 지정.
                {
                    files: "**/*.topojson",
                    contentType: "application/json;charset=UTF-8",
                    cacheControl: "public,max-age=3600,s-maxage=86400,stale-while-revalidate=86400",
                },
            ],
        },

        environment: {
            NEXT_PUBLIC_STAGE: $app.stage,
            DATABASE_URL: process.env.DATABASE_URL!,
            NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET!,
            ...loginKeys,
            // 카카오 연결 끊기 알림 확인용. 없으면 알림을 받지 않을 뿐 로그인은 된다.
            ...(process.env.KAKAO_ADMIN_KEY ? { KAKAO_ADMIN_KEY: process.env.KAKAO_ADMIN_KEY } : {}),
            // 구글·카카오가 로그인 뒤 돌려보낼 주소. .env.production의 값은 예전 도메인이다.
            ...($app.stage === "production" ? { NEXTAUTH_URL: "https://tribes.oceanwalk.kr" } : {}),
            ...(voteSettle ? {
                NATION_SETTLE_FUNCTION_ARN: voteSettle.fn.arn,
                NATION_SCHEDULER_ROLE_ARN: voteSettle.role.arn,
                NATION_SCHEDULER_REGION: aws.getRegionOutput().name,
            } : {}),
        },
        permissions: voteSettle?.schedulePermissions,
        });

        // oceanwalk.kr 소개 페이지. 인증서와 주소는 Route 53의 oceanwalk.kr에 SST가 만든다.
        if ($app.stage === "production") {
            new sst.aws.StaticSite("Home", {
                path: "site",
                domain: { name: "oceanwalk.kr", redirects: ["www.oceanwalk.kr"] },
            });
        }

        return {
        url: site.url,
        };
    },
});
