// SST 배포에서 내용이 바뀐 정적 에셋만 S3에 올리게 한다. sst.config.ts의 run()에서만 쓴다.
//
// SST의 BucketFiles(3.19.3, 4.17.2에서도 동일)는 이전 배포와 같은 파일을 건너뛰려 하지만
// CacheControl을 값이 아닌 포인터로 비교해 항상 다르다고 보고, 배포마다 전체(약 1.1만 개)를 PUT한다.
// 그래서 업로드 목록이 SST에 넘어가기 전에 버킷의 실제 객체와 비교해 같은 파일을 뺀다.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// SST 플랫폼(.sst/platform)에 들어 있는 SDK를 쓴다. SST는 플랫폼을 설치하기 전에도 sst.config.ts를 읽으므로
// 맨 위에서 import하면 새로 받은 폴더에서 배포가 시작되지 않는다. 쓸 때 불러온다.
const loadS3 = () => import("@aws-sdk/client-s3");

// S3 목록에는 헤더가 없으므로 지난 배포의 헤더를 이 파일에 남겨 비교한다.
// SST는 .html을 다른 파일이 모두 올라간 뒤에 올린다. 중간에 실패한 배포가 기록을 남기지 않도록 .html로 둔다.
// CloudFront 원본 경로(_assets) 밖이라 공개되지 않는다.
const MANIFEST_KEY = "_deploy/asset-headers.html";
const READ_CONCURRENCY = 64;

const headersOf = (file) => JSON.stringify([file.cacheControl ?? null, file.contentType]);

/** 버킷 전체의 key → ETag */
async function listEtags(client, bucketName) {
  const { ListObjectsV2Command } = await loadS3();
  const etags = new Map();
  let token;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucketName, ContinuationToken: token }));
    for (const object of page.Contents ?? []) etags.set(object.Key, object.ETag?.replaceAll('"', ""));
    token = page.NextContinuationToken;
  } while (token);
  return etags;
}

/** 지난 배포가 남긴 key → 헤더. 저장 형식은 { 헤더: [key, ...] } */
async function readHeaders(client, bucketName) {
  const { GetObjectCommand } = await loadS3();
  const object = await client.send(new GetObjectCommand({ Bucket: bucketName, Key: MANIFEST_KEY }));
  const groups = JSON.parse(await object.Body.transformToString());
  return new Map(Object.entries(groups).flatMap(([headers, keys]) => keys.map((key) => [key, headers])));
}

/** 버킷에 같은 내용·같은 헤더로 이미 있는 파일을 뺀 업로드 목록 */
export async function selectChangedFiles({ client, bucketName, files, workDir }) {
  const etags = await listEtags(client, bucketName);
  const oldHeaders = etags.has(MANIFEST_KEY) ? await readHeaders(client, bucketName) : new Map();

  const changed = [];
  for (let i = 0; i < files.length; i += READ_CONCURRENCY) {
    const batch = files.slice(i, i + READ_CONCURRENCY);
    const same = await Promise.all(
      batch.map(async (file) => {
        if (!etags.has(file.key) || oldHeaders.get(file.key) !== headersOf(file)) return false;
        // 단일 PUT(SSE-S3) 객체의 ETag는 내용의 MD5다. 다른 방식으로 올라간 객체는 일치하지 않아 다시 올라간다.
        const md5 = createHash("md5").update(await readFile(file.source)).digest("hex");
        return etags.get(file.key) === md5;
      }),
    );
    changed.push(...batch.filter((_, index) => !same[index]));
  }

  const groups = {};
  for (const file of files) (groups[headersOf(file)] ??= []).push(file.key);
  const manifest = JSON.stringify(groups);
  const source = path.join(workDir, "asset-headers.html");
  await mkdir(workDir, { recursive: true });
  await writeFile(source, manifest);

  console.log(`정적 에셋: 전체 ${files.length}개 중 ${changed.length}개 업로드`);
  return [
    ...changed,
    {
      source,
      key: MANIFEST_KEY,
      contentType: "application/json",
      hash: createHash("sha256").update(manifest).digest("hex"),
    },
  ];
}

/** 이후 만들어지는 BucketFiles 리소스의 업로드 목록을 바뀐 파일로 줄인다. 사이트 컴포넌트보다 먼저 부른다. */
export function skipUnchangedAssets(pulumi, workDir) {
  pulumi.runtime.registerStackTransformation(({ name, props, opts }) => {
    if (!name.endsWith(".sst.aws.BucketFiles")) return undefined;
    const files = pulumi
      .all([props.bucketName, props.region, props.files, props.purge])
      .apply(async ([bucketName, region, allFiles, purge]) => {
        // purge는 목록에 없는 파일을 버킷에서 지우므로 목록을 줄이면 안 된다.
        if (purge) return allFiles;
        try {
          const { S3Client } = await loadS3();
          const client = new S3Client({
            region,
            // SST가 sst.config.ts의 AWS 프로파일로 얻어 넘겨주는 자격 증명
            credentials: process.env.SST_AWS_ACCESS_KEY_ID
              ? {
                  accessKeyId: process.env.SST_AWS_ACCESS_KEY_ID,
                  secretAccessKey: process.env.SST_AWS_SECRET_ACCESS_KEY,
                  sessionToken: process.env.SST_AWS_SESSION_TOKEN || undefined,
                }
              : undefined,
          });
          return await selectChangedFiles({ client, bucketName, files: allFiles, workDir });
        } catch (error) {
          console.warn("정적 에셋 비교에 실패해 전체를 업로드합니다:", error);
          return allFiles;
        }
      });
    return { props: { ...props, files }, opts };
  });
}
