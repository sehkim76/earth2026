'use client';

import { watchFirstPlay } from "@/lib/first-play";
import { DEFAULT_MISSION_KEY } from "@/lib/mission-key";
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Dices, Swords } from "lucide-react";
import { GameButton } from "@/components/ui/game-ui";
import { signIn } from 'next-auth/react';
import { LORDS, lordDesign, lordImage, type LordId } from "@/lib/lord-roster";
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
    subtitle = '영주 이름',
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
    const [nicknameCheck, setNicknameCheck] = useState<{ nickname: string; available: boolean; owned: boolean } | null>(null);

    // ✅ LocalStorage에 저장된 닉네임
    const [character, setCharacter] = useState<LordId>(LORDS[0].id);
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
            selectedCharacter: character,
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
    }, [ensureDeviceId, storageKey, ARMissionKey, safeCallbackUrl, character]);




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

        setNicknameCheck({ nickname, available: data.result === "unique" || data.result === "owned", owned: data.result === "owned" });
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
        setNicknameCheck({ nickname: rn, available: data.result === 'unique' || data.result === 'owned', owned: data.result === 'owned' });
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

    if (useSavedView && savedNickname) {
        return (
            <div className="gx-panel grid grid-cols-1 gap-3 p-4 text-center">
                <p className="truncate text-2xl text-[#5a3110]">{savedNickname}</p>
                <GameButton size="lg" shine className="w-full" onClick={() => onConfirmedNickname(savedNickname)}>
                    <Swords size={28} aria-hidden="true" />계속하기
                </GameButton>
                <GameButton tone="paper" size="sm" className="justify-self-center" onClick={changeNickname}>다른 이름</GameButton>
                {authError && <p role="alert" className="gx-lack text-base">{authError}</p>}
            </div>
        );
    }

    const lord = lordDesign(character);
    // 이미 있는 이름이면 그 계정으로 이어지고 저장된 모델을 그대로 쓰므로, 고르기를 잠근다.
    const isExisting = nicknameCheck?.nickname === trimmed && nicknameCheck.owned;

    return (
        <form onSubmit={event => { event.preventDefault(); void handleSubmit(); }} className="gx-panel grid grid-cols-1 gap-3 p-4">
            <label htmlFor="home-nickname" className="sr-only">{title}</label>
            <fieldset disabled={isExisting} className="grid min-w-0 gap-2 disabled:opacity-45">
                <legend className="sr-only">영주 모델 고르기</legend>
                <div className="flex items-center justify-center gap-3">
                    <div aria-hidden="true" className="size-28 shrink-0">
                        <div className="player-walk-sprite" style={{ backgroundImage: `url("${lordImage(lord.id, true)}")` }} />
                    </div>
                    <p aria-live="polite" className="text-xl leading-tight text-[#5a3110]">
                        {lord.name}<span className="block text-base text-[#7a5a34]">{lord.kingdom}</span>
                    </p>
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                    {LORDS.map(item => (
                        <button key={item.id} type="button" aria-label={`${item.kingdom} ${item.name}`} aria-pressed={item.id === character}
                            onClick={() => setCharacter(item.id)} className="gx-card grid place-items-center p-0.5">
                            <img src={lordImage(item.id)} alt="" width={56} height={56} className="size-14 object-contain" />
                        </button>
                    ))}
                </div>
            </fieldset>
            <div className="flex items-center gap-2">
                <input
                    id="home-nickname"
                    className="min-h-14 min-w-0 flex-1 rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] px-4 text-xl text-[#43290f] outline-none focus:border-[#e38a10]"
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
                <button type="button" aria-label="랜덤 닉네임" title="랜덤 닉네임" className="gx-round" onClick={randomNick}><Dices size={30} aria-hidden="true" /></button>
            </div>
            <p id="nickname-help" aria-live="polite" className="min-h-6 text-center text-base">
                {authError ? <span className="gx-lack">{authError}</span> :
                    touched && canSubmit && nicknameCheck?.nickname === trimmed
                        ? isExisting ? <span className="gx-up">이미 있는 영주로 이어서 해요</span> : nicknameCheck.available ? <span className="gx-up">좋은 이름이에요!</span> : <span className="gx-lack">이미 있는 이름이에요</span>
                        : `${minLen}~${maxLen}자 · 특수문자 제외`}
            </p>
            <GameButton type="submit" size="lg" shine disabled={!canSubmit} className="w-full"><Swords size={28} aria-hidden="true" />시작하기</GameButton>
        </form>
    );
}
