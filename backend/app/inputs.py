"""Input rules shared by the web API and the MCP tools. The descriptions are what an assistant reads."""

from typing import Annotated

from pydantic import Field

from app.cart import MAX_QUANTITY

NO_NUL = r"^[^\x00]*$"  # Postgres text cannot hold a NUL character
ID = r"^[\w-]{1,40}$"

RestaurantId = Annotated[str, Field(pattern=ID, description="Restaurant id, for example R001")]
DishId = Annotated[str, Field(pattern=ID, description="Dish id, for example D0001")]
OrderId = Annotated[str, Field(pattern=ID, description="Order id returned by place_order")]
ConfirmationId = Annotated[
    str,
    Field(max_length=100, pattern=NO_NUL, description="The confirmation_id from the user's latest preview_order"),
]
Stars = Annotated[int, Field(ge=1, le=5, description="1 is bad, 5 is great")]
Quantity = Annotated[int, Field(ge=1, le=MAX_QUANTITY, description="How many to add")]
NewQuantity = Annotated[int, Field(ge=0, le=MAX_QUANTITY, description="The new quantity. 0 removes the dish")]

SearchText = Annotated[
    str, Field(max_length=100, description="Words in the dish name or the restaurant name, for example 'paneer biryani'")
]
Cuisine = Annotated[
    str | None,
    Field(
        max_length=50,
        description="One of: Biryani, Chinese, Desserts, Healthy, North Indian, Seafood, South Indian, Street Food",
    ),
]
VegOnly = Annotated[bool, Field(description="Only vegetarian dishes. The user's own diet is always applied as well")]
MaxTotal = Annotated[int | None, Field(gt=0, description="Most to pay in rupees for one dish plus the delivery fee")]
MinRating = Annotated[float | None, Field(ge=0, le=5, description="Lowest restaurant rating")]
MaxEta = Annotated[int | None, Field(gt=0, description="Longest delivery time in minutes")]
MinSpice = Annotated[int | None, Field(ge=0, le=5, description="Lowest spice level. 0 is mild, 4 and 5 are very spicy")]
MaxSpice = Annotated[int | None, Field(ge=0, le=5, description="Highest spice level")]
