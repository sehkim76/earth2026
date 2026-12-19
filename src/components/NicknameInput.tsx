'use client';

import { watchFirstPlay } from "@/lib/first-play";
import { DEFAULT_MISSION_KEY } from "@/lib/mission-key";
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowRight, Shuffle } from "lucide-react";
import { signIn } from 'next-auth/react';
import {
  AUTH_DEVICE_STORAGE_KEY,
  AUTH_MAX_NICKNAME_LENGTH,
  AUTH_MIN_NICKNAME_LENGTH,
  AUTH_NICKNAME_REGEX,
  AUTH_NICKNAME_STORAGE_KEY,
} from '@/lib/auth-claim';


type NicknameInputProps = {
  title?: string;
  subtitle?: string;
  defaultValue?: string;
  minLen?: number;
  maxLen?: number;
  /**
   * 서버에서 전달한 ARMissionKey 초기값 (URL 쿼리에서 추출)
   */
  initialMissionKey?: string;
  trackTerritoryVisit?: Promise<boolean>;

  /**
   * localStorage 저장 키
   */
  storageKey?: string;

  /**
   * 입력 허용 규칙: 기본은 한글/영문/숫자/공백/언더스코어
   */
  allowRegex?: RegExp;
   
};

export default function NicknameInput({
    title = '닉네임을 입력해 주세요',
    subtitle = '게임에서 표시될 이름이에요',
    defaultValue = '',
    minLen = AUTH_MIN_NICKNAME_LENGTH,
    maxLen = AUTH_MAX_NICKNAME_LENGTH,

    storageKey = AUTH_NICKNAME_STORAGE_KEY,
    allowRegex = AUTH_NICKNAME_REGEX,
    initialMissionKey = '',
    trackTerritoryVisit,
}: NicknameInputProps) {
    const searchParams = useSearchParams();
    const rawCallbackUrl = searchParams?.get('callbackUrl') ?? null;
    const safeCallbackUrl = rawCallbackUrl && rawCallbackUrl.startsWith('/') && !rawCallbackUrl.startsWith('//')
        ? rawCallbackUrl
        : '/map';
    const ARMissionKey = useMemo(() => {
        if (initialMissionKey.trim().length > 0) {
            return initialMissionKey.trim();
        }
        const candidates: Array<string | null> = [
            searchParams?.get('ARMissionKey') ?? null,
            searchParams?.get('armissionkey') ?? null,
            searchParams?.get('armissionKey') ?? null,
        ];
        if (rawCallbackUrl) {
            try {
                const nested = new URL(rawCallbackUrl, window.location.origin).searchParams;
                candidates.push(
                    nested.get('ARMissionKey'),
                    nested.get('armissionkey'),
                    nested.get('armissionKey'),
                );
            } catch {
            }
        }
        for (const candidate of candidates) {
            const trimmed = candidate?.trim() ?? '';
            if (trimmed.length > 0) {
                return trimmed;
            }
        }
        return DEFAULT_MISSION_KEY;
    }, [searchParams, rawCallbackUrl, initialMissionKey]);
    
    console.log("[NicknameInput] ARMissionKey from URL:", ARMissionKey);
    
    useEffect(() => {
        if (!trackTerritoryVisit) return;
        try { if (localStorage.getItem(storageKey)) return; } catch { return; }
        let cancelled = false;
        let stop: (() => void) | undefined;
        void Promise.resolve(trackTerritoryVisit).then(enabled => {
            if (enabled && !cancelled) stop = watchFirstPlay(ARMissionKey, true);
        }).catch(() => {});
        return () => { cancelled = true; stop?.(); };
    }, [ARMissionKey, trackTerritoryVisit, storageKey]);
    const [value, setValue] = useState(defaultValue);
    const [touched, setTouched] = useState(false);
    const [nicknameCheck, setNicknameCheck] = useState<{ nickname: string; available: boolean } | null>(null);

    // ✅ LocalStorage에 저장된 닉네임
    const [savedNickname, setSavedNickname] = useState<string>('');
    const [authError, setAuthError] = useState<string>('');
    const deviceIdRef = useRef<string>('');

    // ✅ 저장된 닉네임을 보여줄지 여부
    const [useSavedView, setUseSavedView] = useState(false);

    
    const ensureDeviceId = useCallback((): string => {
        if (deviceIdRef.current) {
            return deviceIdRef.current;
        }

        const saved = window.localStorage.getItem(AUTH_DEVICE_STORAGE_KEY)?.trim() ?? '';
        if (saved) {
            deviceIdRef.current = saved;
            return saved;
        }

        const created = crypto.randomUUID();
        window.localStorage.setItem(AUTH_DEVICE_STORAGE_KEY, created);
        deviceIdRef.current = created;
        return created;
    }, [deviceIdRef]);

    const onConfirmedNickname = useCallback(async (nickname: string, targetDeviceId?: string) => {
        console.log("[NicknameInput] 로그인 시도 시작", { nickname, hasTargetDeviceId: !!targetDeviceId, ARMissionKey });
        
        const resolvedDeviceId = targetDeviceId ?? ensureDeviceId();
        console.log("[NicknameInput] deviceId 확보", { resolvedDeviceId });
        
        if (!resolvedDeviceId) {
            console.error("[NicknameInput] 기기 식별 정보 없음");
            setAuthError('기기 식별 정보를 확인할 수 없습니다. 다시 시도해 주세요.');
            return;
        }

        console.log("[NicknameInput] signIn 호출 전", { nickname, resolvedDeviceId, ARMissionKey });
        
        const result = await signIn('credentials', {
            redirect: false,
            nickname,
            deviceId: resolvedDeviceId,
            ARMissionKey,
            callbackUrl: safeCallbackUrl,
        });

        console.log("[NicknameInput] signIn 결과", { result, error: result?.error });

        if (!result || result.error) {
            console.error("[NicknameInput] 로그인 실패", { error: result?.error });
            setAuthError('이미 다른 기기에서 사용 중인 아이디이거나 로그인에 실패했습니다.');
            return;
        }

        console.log("[NicknameInput] 로그인 성공, localStorage 저장", { nickname });
        
        try {
            window.localStorage.setItem(storageKey, nickname);
            console.log("[NicknameInput] localStorage 저장 완료");
        } catch (e) {
            console.error("[NicknameInput] localStorage 저장 실패", e);
        }

        console.log("[NicknameInput] /map으로 이동");
        window.location.href = safeCallbackUrl;
    }, [ensureDeviceId, storageKey, ARMissionKey, safeCallbackUrl]);




    // ✅ 클라이언트에서 localStorage 로드
    useEffect(() => {
            try {
            ensureDeviceId();

            const saved = window.localStorage.getItem(storageKey)?.trim() ?? '';
            if (saved) {
                setTimeout(() => {
                    setSavedNickname(saved);
                    setUseSavedView(true);
                }, 0);
            }
            } catch {
            // localStorage 접근 실패(사파리 프라이빗 등) 시 무시
            }
    }, [ensureDeviceId, storageKey]);


    const trimmed = useMemo(() => value.trim(), [value]);

    const canSubmit = trimmed.length >= minLen && trimmed.length <= maxLen && allowRegex.test(trimmed);

    const handleSubmit = async () => {
        setTouched(true);
        if (!canSubmit) return;

        setAuthError('');
        await onConfirmedNickname(trimmed);
    };

    //const a = ['용감한', '반짝이는', '신비한', '빠른', '차분한', '똑똑한', '귀여운'];
    //const b = ['탐험가', '라이더', '마법사', '도전자', '챔피언', '연구자', '크리에이터'];

    const a = ['용감한', '밝은', ' 웃긴', '사랑스런', '귀여운', '멋진', '씩씩한', '당당한', '똑똑한', '용감'];
    const b = ['탐험가', '라이더', '마법사', '도전자', '챔피언', '연구자', '크리에이터', '히어로', '레전드', '어린이'];

    const checkNickname = useCallback(async (nickname: string) => {
    console.log("[checkNickname] 시작:", nickname);
    try {
        const resolvedDeviceId = ensureDeviceId();

        const res = await fetch('/api/login/check_nickname', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ nickname, deviceId: resolvedDeviceId }),
        });
        const data = (await res.json()) as { result?: string };
        
        console.log("[checkNickname] 결과:", data);

        setNicknameCheck({ nickname, available: data.result === "unique" || data.result === "owned" });
    } catch (e) {
        console.log("[checkNickname] 에러:", e);
        setNicknameCheck(null);
    }
    }, [ensureDeviceId]);

    const debounceRef = useRef<NodeJS.Timeout | null>(null);


    const generateRandomNickname = () => {
        const adj = a[Math.floor(Math.random() * a.length)];
        const noun = b[Math.floor(Math.random() * b.length)];
        return adj + noun;
    };

    const generateRandomNumber = (min: number, max: number) => {
        return Math.floor(Math.random() * (max - min)) + min;
    }

    const randomNick = async () => {
        const resolvedDeviceId = ensureDeviceId();
        const r : string = generateRandomNickname();
        let rn : string = r;
        
        console.log("[randomNick] 생성된 닉네임:", rn);
        
        let res = await fetch('/api/login/check_nickname', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ nickname: r, deviceId: resolvedDeviceId }),
        });
        let data = (await res.json()) as { result?: string };
        
        console.log("[randomNick] 첫 결과:", data);

        while (data.result === 'duplicate') {
            rn = r + generateRandomNumber(0, 10000).toString();
            console.log("[randomNick] 중복, 새 닉네임:", rn);
            res = await fetch('/api/login/check_nickname', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ nickname: rn, deviceId: resolvedDeviceId }),
            });
            data = (await res.json()) as { result?: string };
            console.log("[randomNick] 재확인 결과:", data);
        }
        
        console.log("[randomNick] 최종:", rn, "result:", data.result);
        
        setValue(rn);
        setTouched(true);
        setNicknameCheck({ nickname: rn, available: data.result === 'unique' || data.result === 'owned' });
    };

    const changeNickname = () => {
        // ✅ 입력 모드로 복귀
        setUseSavedView(false);
        setValue('');
        setTouched(false);
        setAuthError('');
        setNicknameCheck(null);

        try {
            window.localStorage.removeItem(storageKey);
        } catch {
        }
    };

    const primaryButton = "inline-flex min-h-11 items-center justify-center gap-2 rounded-sm bg-[#184b3c] px-5 font-bold text-white hover:bg-[#10382d] disabled:cursor-not-allowed disabled:bg-[#56695d]";
    const secondaryButton = "inline-flex min-h-11 items-center justify-center gap-2 rounded-sm px-3 font-bold text-[#274e41] hover:bg-[#e5e8d9]";

    if (useSavedView && savedNickname) {
        return (
            <div className="space-y-3">
                <p className="text-lg font-bold">{savedNickname} 님, 다시 오셨군요.</p>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={primaryButton} onClick={() => onConfirmedNickname(savedNickname)}>
                        계속하기 <ArrowRight size={18} aria-hidden="true" />
                    </button>
                    <button type="button" className={secondaryButton} onClick={changeNickname}>닉네임 변경</button>
                </div>
                {authError && <p role="alert" className="text-sm text-red-800">{authError}</p>}
            </div>
        );
    }

    return (
        <form onSubmit={event => { event.preventDefault(); void handleSubmit(); }} className="space-y-2">
            <label htmlFor="home-nickname" className="block font-bold">{title}</label>
            <div className="flex max-w-md gap-2">
                <input
                    id="home-nickname"
                    className="min-h-11 min-w-0 flex-1 rounded-sm border border-[#788777] bg-white px-3 text-[#18372c]"
                    aria-describedby="nickname-help"
                    placeholder={subtitle}
                    maxLength={maxLen + 10}
                    autoComplete="off"
                    value={value}
                    onChange={event => {
                        const nickname = event.target.value.trim();
                        setValue(event.target.value);
                        setTouched(true);
                        setAuthError("");
                        if (debounceRef.current) clearTimeout(debounceRef.current);
                        if (nickname.length >= minLen && nickname.length <= maxLen && allowRegex.test(nickname)) {
                            debounceRef.current = setTimeout(() => { void checkNickname(nickname); }, 250);
                        }
                    }}
                />
                <button className={primaryButton} type="submit" disabled={!canSubmit}>
                    시작하기 <ArrowRight size={16} aria-hidden="true" />
                </button>
            </div>
            <div className="flex max-w-md flex-wrap items-center justify-between gap-x-2">
                <p id="nickname-help" className="text-sm text-[#4e6054]">한글·영문·숫자·공백·밑줄 {minLen}~{maxLen}자</p>
                <button className={secondaryButton} type="button" onClick={randomNick}>
                    <Shuffle size={16} aria-hidden="true" /> 랜덤 닉네임
                </button>
            </div>
            <p aria-live="polite" className="text-sm text-[#733822]">
                {authError || (touched && canSubmit && nicknameCheck?.nickname === trimmed
                    ? nicknameCheck.available ? "사용할 수 있는 닉네임입니다." : "이미 사용 중인 닉네임입니다."
                    : "")}
            </p>
        </form>
    );
}
