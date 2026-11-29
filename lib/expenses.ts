import { collection, orderBy, query } from "firebase/firestore";
import { db } from "./firebase";

export const expensesCollection = collection(db, "expenses");
export const expensesQuery = query(expensesCollection, orderBy("createdAtMs", "desc"));
