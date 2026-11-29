import { useEffect, useState } from "react";
import { onSnapshot, type CollectionReference } from "firebase/firestore";

export function useSpendingRecords<T>(ref: CollectionReference) {
  const [state, setState] = useState<{ rows: ({ id: string } & T)[]; loading: boolean; error: boolean }>({ rows: [], loading: true, error: false });
  useEffect(() => onSnapshot(ref, (snapshot) => {
    setState({ rows: snapshot.docs.map((item) => ({ ...(item.data() as T), id: item.id })), loading: false, error: false });
  }, () => setState({ rows: [], loading: false, error: true })), [ref]);
  return state;
}
