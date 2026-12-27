import { Prisma } from "@/generated/prisma/client";

/** Same precedence as loadUnits, including empty armies and pre-units saves. */
export const storedUnitArray = Prisma.sql`
  CASE WHEN jsonb_typeof(data -> 'units') = 'array' THEN data -> 'units'
       WHEN jsonb_typeof(data -> 'servants') = 'array' THEN data -> 'servants'
       ELSE '[]'::jsonb END
`;

/** 부대가 타지 않은 채 바다에 있는 군선 (loadWarships) */
export const storedWarshipArray = Prisma.sql`
  CASE WHEN jsonb_typeof(data -> 'warships') = 'array' THEN data -> 'warships' ELSE '[]'::jsonb END
`;
