import React from 'react';
import { Redirect } from 'expo-router';

// Keep old links working without putting a placeholder screen on the back stack.
export default function ExpenseChoiceLink() {
  return <Redirect href="/(tabs)?openExpense=true" />;
}
