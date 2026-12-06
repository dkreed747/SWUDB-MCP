# Weighing options, and brews with no tournament data

**Weighing two options.** Say what each buys in terms of the principles: which gives the
turn-1 play, which impacts the board more in your favour, which needs fewer things to go
right, which helps spend all the resources, which serves the idea (in competition prep,
which does better against the expected field), and what each costs. A third copy of the
better card is usually stronger than a first copy of the next one. Then recommend one,
and let the player decide when the answer turns on taste.

**A budget.** Cost is reported, not optimised, unless the player asks for a budget. Then
start from the cards check_deck's price line names as the priciest, look for cheaper
options with search_cards `order: "price"` (there is no price filter) and `prices: true`
in search_cards and check_deck, and give what each swap saves (diff_decks).

**A brew with no tournament data.** When compare_deck, get_archetype or get_matchups find
nothing for the leader + base, lean on the principles and say the meta check is thin. You
can still check the field (get_meta) and reason about how the deck handles the most played
archetypes' plans, saying it is reasoning, not data.
Karabast games (get_karabast_stats, get_karabast_cards) often cover such a leader, base or
card, but they are casual games by self-selected players: use them as a hint where
tournaments are silent, and let tournament data win where both speak.
