package com.example

import com.example.Order as PurchaseOrder
import com.example.util.Helper
import com.example.util.topHelper

fun Order.describe(): String = title + ":" + label

fun use() {
    val order = PurchaseOrder(1, "book")
    val description = order.describe()
    val kind = Kind.SPECIAL
    val label = kind.label
    val matched = Kind.SIMPLE.matches(kind)
    val empty = PurchaseOrder.empty()
    val summary = empty.summary()
    val tagged = Helper.tag(description)
    val helperName = topHelper()
}
