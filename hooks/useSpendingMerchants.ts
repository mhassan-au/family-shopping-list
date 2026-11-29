import { useEffect, useState } from "react";
import { onSnapshot } from "firebase/firestore";
import { merchantReviews } from "@/lib/spendingStore";

export function useSpendingMerchants(enabled: boolean) {
  const [categories, setCategories] = useState(new Map<string, string>());
  useEffect(() => {
    if (!enabled) return;
    return onSnapshot(merchantReviews, (snapshot) => {
      setCategories(new Map(snapshot.docs.map((record) => [record.data().merchant, record.data().category])));
    }, () => setCategories(new Map()));
  }, [enabled]);
  return categories;
}
