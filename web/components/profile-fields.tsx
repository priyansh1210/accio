import type { User } from '@/lib/types'

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']
const DIETS = { veg: 'Vegetarian', eggetarian: 'Vegetarian + egg', jain: 'Jain', nonveg: 'Everything' }

type Props = { user?: User }

const Address = ({ user }: Props) => (
  <label>
    Delivery address
    <input name="address" required maxLength={300} autoComplete="street-address" defaultValue={user?.address} />
  </label>
)

const City = ({ user }: Props) => (
  <label>
    City
    <select name="city" defaultValue={user?.city}>
      {CITIES.map((city) => <option key={city}>{city}</option>)}
    </select>
  </label>
)

const Diet = ({ user }: Props) => (
  <label>
    Diet
    <select name="diet" defaultValue={user?.diet}>
      {Object.entries(DIETS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  </label>
)

const Allergies = ({ user }: Props) => (
  <label>
    Allergies, separated by commas
    <input name="allergens" placeholder="peanut, dairy" defaultValue={user && allergiesOf(user)} />
  </label>
)

const Budget = ({ user }: Props) => (
  <label>
    Usual budget per order in ₹ (optional)
    <input name="budget" type="number" min={1} max={100000} step={1} defaultValue={user?.budget ?? undefined} />
  </label>
)

/** Everything, for signing up. */
export const ProfileFields = () => <><Address /><div className="row"><City /><Diet /></div><Allergies /><Budget /></>
export const AddressFields = ({ user }: Props) => <><Address user={user} /><City user={user} /></>
export const DietFields = ({ user }: Props) => <><Diet user={user} /><Allergies user={user} /><Budget user={user} /></>

const allergiesOf = (user: User) => [...user.allergens, ...user.untracked_allergens].join(', ')

/**
 * The whole profile. What the form does not ask for stays as it is.
 * No form asks for the exact position. It belongs to the address, so it is kept as long as that is.
 */
export function readProfile(form: FormData, user?: User) {
  const now: Record<string, string> = user ? { address: user.address, city: user.city, diet: user.diet, allergens: allergiesOf(user), budget: String(user.budget ?? '') } : {}
  const text = (name: string) => String(form.get(name) ?? now[name] ?? '').trim()
  const moved = text('address') !== user?.address || text('city') !== user.city
  return {
    ...(user && !moved && { lat: user.lat, lng: user.lng }),
    address: text('address'),
    city: text('city'),
    diet: text('diet'),
    allergens: text('allergens').split(',').map((a) => a.trim()).filter(Boolean),
    budget: text('budget') ? Number(text('budget')) : null,
  }
}
