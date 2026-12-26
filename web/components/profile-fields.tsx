import type { User } from '@/lib/types'

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']
const DIETS = { veg: 'Vegetarian', eggetarian: 'Vegetarian + egg', jain: 'Jain', nonveg: 'Everything' }

export function ProfileFields({ user }: { user?: User }) {
  return (
    <>
      <label>
        Delivery address
        <input name="address" required maxLength={300} autoComplete="street-address" defaultValue={user?.address} />
      </label>
      <div className="row">
        <label>
          City
          <select name="city" defaultValue={user?.city}>
            {CITIES.map((city) => <option key={city}>{city}</option>)}
          </select>
        </label>
        <label>
          Diet
          <select name="diet" defaultValue={user?.diet}>
            {Object.entries(DIETS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      <label>
        Allergies, separated by commas
        <input
          name="allergens"
          placeholder="peanut, dairy"
          defaultValue={user && [...user.allergens, ...user.untracked_allergens].join(', ')}
        />
      </label>
      <label>
        Usual budget per order in ₹ (optional)
        <input name="budget" type="number" min={1} max={100000} step={1} defaultValue={user?.budget ?? undefined} />
      </label>
    </>
  )
}

/** The form has no field for the exact position. It belongs to the address, so it is kept as long as that is. */
export function readProfile(form: FormData, user?: User) {
  const text = (name: string) => String(form.get(name) ?? '').trim()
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
