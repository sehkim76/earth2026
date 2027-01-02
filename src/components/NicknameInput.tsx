'use client';

import { watchFirstPlay } from "@/lib/first-play";
import { DEFAULT_MISSION_KEY } from "@/lib/mission-key";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Dices, Mail, Swords } from "lucide-react";
import { EmailLogin } from "@/components/email-login";
import { GameButton } from "@/components/ui/game-ui";
import { getSession, signIn } from 'next-auth/react';
import { leave } from "@/lib/push-client";
import { LORDS, lordDesign, lordImage, type LordId } from "@/lib/lord-roster";
import {
  AUTH_DEVICE_STORAGE_KEY,
  AUTH_MAX_NICKNAME_LENGTH,
  AUTH_MIN_NICKNAME_LENGTH,
  AUTH_NICKNAME_REGEX,
  AUTH_NICKNAME_STORAGE_KEY,
} from '@/lib/auth-claim';


type NicknameInputProps = {
  /** 로그인은 했지만 아직 영주가 없는 상태 */
  signedIn: boolean;
  title?: string;
  subtitle?: string;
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

const DUPLICATE_MESSAGE = '이미 있는 이름이에요. 내 영주라면 마지막으로 접속한 기기에서 로그인해 주세요';
const SOCIAL_BUTTON = 'flex min-h-14 w-full items-center justify-center gap-3 rounded-2xl text-lg font-bold';

export default function NicknameInput({
    signedIn,
    title = '닉네임을 입력해 주세요',
    subtitle = '영주 이름',
    minLen = AUTH_MIN_NICKNAME_LENGTH,
    maxLen = AUTH_MAX_NICKNAME_LENGTH,

    storageKey = AUTH_NICKNAME_STORAGE_KEY,
    allowRegex = AUTH_NICKNAME_REGEX,
    initialMissionKey = '',
    trackTerritoryVisit,
}: NicknameInputProps) {
    const searchParams = useSearchParams();
    const rawCallbackUrl = searchParams?.get('callbackUrl') ?? null;
    const safeCallbackUrl = rawCallbackUrl && rawCallbackUrl.startsWith('/') && !/^\/[/\\]/.test(rawCallbackUrl)
        ? rawCallbackUrl
        : `/map${searchParams?.get('near') ? `?near=${encodeURIComponent(searchParams.get('near')!)}` : ''}`;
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
    const [value, setValue] = useState('');
    const [touched, setTouched] = useState(false);
    const [nicknameCheck, setNicknameCheck] = useState<{ nickname: string; available: boolean; owned: boolean } | null>(null);

    const [character, setCharacter] = useState<LordId>(LORDS[0].id);
    const [authError, setAuthError] = useState<string>('');
    const deviceIdRef = useRef<string>('');

    const [isOver14, setIsOver14] = useState(false);
    const [busy, setBusy] = useState(false);
    const [isEmailOpen, setIsEmailOpen] = useState(false);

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

    const trimmed = useMemo(() => value.trim(), [value]);

    const canSubmit = trimmed.length >= minLen && trimmed.length <= maxLen && allowRegex.test(trimmed);

    const handleSubmit = async () => {
        setTouched(true);
        if (!canSubmit || !isOver14 || busy) return;

        setAuthError('');
        setBusy(true);
        try {
            const res = await fetch('/api/login/signup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nickname: trimmed, deviceId: ensureDeviceId(), ARMissionKey, selectedCharacter: character, isOver14 }),
            });
            if (res.ok) {
                try { window.localStorage.setItem(storageKey, trimmed); } catch {}
                // 새로 이어진 계정이 로그인 쿠키에 담기게 한 번 다시 읽는다.
                await getSession();
                window.location.href = safeCallbackUrl;
                return;
            }
            const { result } = await res.json().catch(() => ({})) as { result?: string };
            setAuthError(result === 'taken' ? '그사이 다른 사람이 이 이메일로 가입했어요. 다른 계정으로 로그인해 주세요.'
                : res.status === 409 ? DUPLICATE_MESSAGE
                : res.status === 401 ? '로그인이 풀렸어요. 새로고침한 뒤 다시 로그인해 주세요.'
                : '영주를 만들지 못했어요. 다시 시도해 주세요.');
        } catch {
            setAuthError('연결이 끊겼어요. 다시 시도해 주세요.');
        }
        setBusy(false);
    };

    //const a = ['용감한', '반짝이는', '신비한', '빠른', '차분한', '똑똑한', '귀여운'];
    //const b = ['탐험가', '라이더', '마법사', '도전자', '챔피언', '연구자', '크리에이터'];

    const a = ['용감한', '밝은', '웃긴', '사랑스런', '귀여운', '멋진', '씩씩한', '당당한', '똑똑한', '용감'];
    const b = ['탐험가', '라이더', '마법사', '도전자', '챔피언', '연구자', '크리에이터', '히어로', '레전드', '어린이'];

    const checkNickname = useCallback(async (nickname: string) => {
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

        setNicknameCheck({ nickname, available: data.result === "unique" || data.result === "owned", owned: data.result === "owned" });
    } catch {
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

        let res = await fetch('/api/login/check_nickname', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ nickname: r, deviceId: resolvedDeviceId }),
        });
        let data = (await res.json()) as { result?: string };

        while (data.result === 'duplicate') {
            rn = r + generateRandomNumber(0, 1000).toString();
            res = await fetch('/api/login/check_nickname', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ nickname: rn, deviceId: resolvedDeviceId }),
            });
            data = (await res.json()) as { result?: string };
        }

        setValue(rn);
        setTouched(true);
        setNicknameCheck({ nickname: rn, available: data.result === 'unique' || data.result === 'owned', owned: data.result === 'owned' });
    };

    // 이 기기에서 예전에 쓰던 이름이 있으면 채워 두어 그 계정을 바로 이어받게 한다.
    useEffect(() => {
        if (!signedIn) return;
        let saved = '';
        try { saved = window.localStorage.getItem(storageKey)?.trim() ?? ''; } catch {}
        if (!saved) return;
        const timer = setTimeout(() => {
            setValue(saved);
            setTouched(true);
            void checkNickname(saved);
        }, 0);
        return () => clearTimeout(timer);
    }, [signedIn, storageKey, checkNickname]);

    if (!signedIn) {
        const login = (provider: 'google' | 'kakao') => {
            // 돌아온 뒤에도 초대 주소의 값이 남도록 지금 주소로 돌아온다. 지난 오류 표시는 뺀다.
            const back = new URL(window.location.href);
            back.searchParams.delete('error');
            void signIn(provider, { callbackUrl: back.toString() });
        };
        return (
            <div className="gx-panel grid grid-cols-1 gap-3 p-4">
                <button type="button" onClick={() => login('kakao')} className={`${SOCIAL_BUTTON} bg-[#fee500] text-[#191919]`}>
                    <svg viewBox="0 0 24 24" className="size-6" aria-hidden="true"><path fill="currentColor" d="M12 3C6.5 3 2 6.5 2 10.8c0 2.8 1.9 5.2 4.7 6.6l-1 3.6c-.1.3.3.6.6.4l4.3-2.8 1.4.1c5.5 0 10-3.5 10-7.9S17.5 3 12 3Z" /></svg>
                    카카오로 시작하기
                </button>
                <button type="button" onClick={() => login('google')} className={`${SOCIAL_BUTTON} border border-[#747775] bg-white text-[#1f1f1f]`}>
                    <svg viewBox="0 0 48 48" className="size-6" aria-hidden="true">
                        <path fill="#EA4335" d="M24 9.500c3.540 0 6.710 1.220 9.210 3.600l6.850-6.850C35.900 2.380 30.470 0 24 0 14.620 0 6.510 5.380 2.560 13.220l7.980 6.190C12.430 13.720 17.740 9.500 24 9.500z" />
                        <path fill="#4285F4" d="M46.980 24.550c0-1.570-.15-3.090-.38-4.550H24v9.020h12.940c-.58 2.960-2.260 5.480-4.780 7.180l7.730 6c4.510-4.180 7.090-10.360 7.090-17.650z" />
                        <path fill="#FBBC05" d="M10.530 28.590c-.48-1.450-.76-2.990-.76-4.590s.27-3.140.76-4.590l-7.980-6.190C.92 16.460 0 20.120 0 24c0 3.880.92 7.540 2.560 10.780l7.970-6.190z" />
                        <path fill="#34A853" d="M24 48c6.480 0 11.930-2.130 15.890-5.810l-7.730-6c-2.150 1.450-4.920 2.300-8.160 2.300-6.260 0-11.570-4.220-13.470-9.910l-7.980 6.190C6.510 42.620 14.620 48 24 48z" />
                    </svg>
                    Google로 시작하기
                </button>
                {isEmailOpen ? <EmailLogin /> : (
                    <button type="button" onClick={() => setIsEmailOpen(true)} className={`${SOCIAL_BUTTON} border border-[#b98a45] bg-[#fffdf4] text-[#43290f]`}>
                        <Mail className="size-6" aria-hidden="true" />
                        이메일로 시작하기
                    </button>
                )}
                {searchParams?.get('error') && <p role="alert" className="gx-lack text-center text-base">로그인하지 못했어요. 다시 시도해 주세요.</p>}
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
                        ? isExisting ? <span className="gx-up">이 기기에서 쓰던 영주로 이어서 해요</span> : nicknameCheck.available ? <span className="gx-up">좋은 이름이에요!</span> : <span className="gx-lack">{DUPLICATE_MESSAGE}</span>
                        : `${minLen}~${maxLen}자 · 특수문자 제외`}
            </p>
            <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 text-base">
                <input type="checkbox" checked={isOver14} onChange={event => setIsOver14(event.target.checked)} className="size-6 accent-[#58b02c]" />
                만 14세 이상입니다
            </label>
            <p className="text-center text-sm">시작하면 <a href="/terms" target="_blank" className="underline">이용약관</a>에 동의하는 것으로 봅니다. 모으는 정보는 <a href="/privacy" target="_blank" className="underline">개인정보처리방침</a>에 있습니다.</p>
            <GameButton type="submit" size="lg" shine disabled={!canSubmit || !isOver14 || busy} className="w-full"><Swords size={28} aria-hidden="true" />시작하기</GameButton>
            <GameButton tone="paper" size="sm" className="justify-self-center" onClick={() => void leave(window.location.href)}>다른 계정으로 로그인</GameButton>
        </form>
    );
}
