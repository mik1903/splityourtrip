import type { FriendContact } from '../features/contacts/useContactsStore';

const digits = (s?: string) => s?.replace(/\D/g, '') || '';
const key = (c: FriendContact) => {
  const n = digits(c.phoneNumber || c.cleanPhone);
  return n ? 'tel:' + n.replace(/^(91|0)(?=\d{10}$)/, '') : 'id:' + c.id;
};

export function searchContacts(friends: FriendContact[], device: FriendContact[], query: string) {
  const q = query.trim().toLowerCase();
  const phone = /^[+\d() .-]+$/.test(q) ? digits(q) : '';
  const known = new Map<string,FriendContact[]>();
  for (const c of friends) {
    const k=key(c);
    known.set(k,[...(known.get(k)||[]),c]);
  }
  const found = new Map<string, FriendContact>();
  for (const c of q ? [...friends, ...device] : friends) {
    if (!q || c.name.toLowerCase().includes(q) ||
        (phone && digits(c.phoneNumber || c.cleanPhone).includes(phone))) {
      const k = key(c);
      const matches=known.get(k);
      if (matches) {
        for (const friend of matches) {
          if (friend===c || !friends.includes(c)) found.set('friend:'+friend.id,friend);
        }
      } else if (!found.has(k)) found.set(k,c);
    }
  }
  return Array.from(found.values());
}
