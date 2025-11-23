import { useEffect, useRef } from 'react';

export function useInterval(cb: () => void, ms: number | null) {
    const ref = useRef(cb);
    useEffect(() => { ref.current = cb; }, [cb]);
    useEffect(() => {
        if (ms === null) return;
        const id = setInterval(() => ref.current(), ms);
        return () => clearInterval(id);
    }, [ms]);
}
